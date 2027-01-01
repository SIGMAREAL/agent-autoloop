"""Install a merged tree. This program runs from a pinned, separately installed release."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid


def transaction(ports, interrupted=False):
    phase = "interrupted"
    if not interrupted:
        try:
            for phase in ("activate", "health"):
                ports.stage(phase)
            return "live", phase
        except Exception:
            pass
    try:
        ports.stage("restore")
        ports.stage("check_previous")
        return "rolled_back", phase
    except Exception:
        return "incident", phase


def require(condition):
    if not condition:
        raise RuntimeError("release_check_failed")


def read(path):
    return json.loads(path.read_text())


def save(path, data):
    temp = path.with_name("." + path.name + uuid.uuid4().hex)
    with temp.open("x") as writer:
        json.dump(data, writer, ensure_ascii=False, indent=2)
        writer.flush()
        os.fsync(writer.fileno())
    os.replace(temp, path)


def command(*args, cwd=None, timeout=60):
    return subprocess.run(args, capture_output=True, text=True, cwd=cwd, timeout=timeout, check=True).stdout.strip()


def git(path, *args):
    return command("git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-C", path, *args, timeout=160)


def edge_request(origin, path, body=None):
    headers = {"User-Agent": "Petwins-Assistant-Health/1.0"}
    if body is not None:
        headers.update({"Content-Type": "application/json", "Origin": origin})
    return urllib.request.Request(origin + path, None if body is None else json.dumps(body).encode(), headers)


def online_hash(origin):
    with urllib.request.urlopen(edge_request(origin, "/app.js"), timeout=12) as response:
        return hashlib.sha256(response.read()).hexdigest()


def probe(config, revision):
    req = urllib.request.Request("http://127.0.0.1:%d/health" % config["port"],
                                 headers={"Authorization": "Bearer " + config["token"]})
    with urllib.request.urlopen(req, timeout=4) as response:
        result = json.load(response)
        require(result["ok"] and result["revision"] == revision)


def active(label):
    result = subprocess.run(["launchctl", "list", label], capture_output=True, text=True)
    match = re.search(r'"PID"\s*=\s*(\d+)', result.stdout)
    return int(match[1]) if match else None


def restart(label):
    domain = "gui/" + str(os.getuid())
    old = active(label)
    if subprocess.run(["launchctl", "print", domain + "/" + label], capture_output=True).returncode == 0:
        command("launchctl", "bootout", domain + "/" + label, timeout=100)
    for _ in range(180):
        if not old:
            break
        try:
            os.kill(old, 0)
        except ProcessLookupError:
            break
        time.sleep(0.25)
    else:
        raise RuntimeError("shutdown_timeout")
    command("launchctl", "bootstrap", domain, Path.home() / "Library/LaunchAgents" / (label + ".plist"))


class Install:
    def __init__(self, settings, base, target, tree):
        self.cfg = settings
        self.base, self.target, self.tree = base, target, tree
        self.private = Path(settings["config"])
        self.link = Path(settings["app"])
        self.home = self.link.parent
        self.root = Path(settings["releases"])
        self.folder = self.root / (target + "-assistant")
        self.marker = self.root / (target + ".receipt")
        self.template = Path(settings["template"])
        self.domain = settings["origin"]
        self.control = self.template / "services/maozai-ops"

    def version(self):
        parts = json.loads(command("wrangler", "deployments", "status", "--json", cwd=self.control))["versions"]
        require(len(parts) == 1 and parts[0]["percentage"] == 100)
        return parts[0]["version_id"]

    def ready(self, revision):
        require(git(self.link, "rev-parse", "HEAD") == revision)
        config = read(self.private)
        require(config["development"]["revision"] == revision)
        probe(config, revision)
        require(all(active(s) for s in self.cfg["agents"]))
        with urllib.request.urlopen("http://127.0.0.1:3350/healthz", timeout=3) as res:
            require(res.status == 200)
        req = edge_request(self.domain, "/api", {"op": "view", "id": self.cfg["probe"]})
        try:
            urllib.request.urlopen(req, timeout=10)
        except urllib.error.HTTPError as e:
            require(e.code == 401)
        else:
            raise RuntimeError("expected_login")
        if self.state.get("web"):
            expected = "new_hash" if revision == self.target else "old_hash"
            require(online_hash(self.domain) == self.state[expected])

    def prepare(self):
        previous = self.link.resolve()
        require(self.link.is_symlink() and git(previous, "rev-parse", "HEAD") == self.base)
        require(read(self.private)["development"]["revision"] == self.base)
        git(previous, "fetch", "--no-tags", "origin", "main")
        require(git(previous, "rev-parse", "FETCH_HEAD") == self.target)
        require(git(previous, "show", "-s", "--format=%T", self.target) == self.tree)
        if not self.folder.exists():
            git(previous, "worktree", "add", "--detach", "--quiet", self.folder, self.target)
        require(git(self.folder, "rev-parse", "HEAD") == self.target)
        require(not git(self.folder, "status", "--porcelain"))
        for sub in self.cfg["modules"]:
            modules = self.folder / sub / "node_modules"
            if not modules.exists():
                modules.symlink_to(self.template / sub / "node_modules")
        web = bool(git(previous, "diff", "--name-only", self.base, self.target, "--", "web/"))
        state = {"previous": str(previous), "web": web, "revision": self.target, "base": self.base, "tree": self.tree}
        if web:
            modules = self.folder / "web/node_modules"
            if not modules.exists():
                command("/bin/cp", "-cR", self.template / "web/node_modules", self.folder / "web", timeout=180)
            command("node", "build.mjs", cwd=self.folder / "web", timeout=120)
            state["worker"] = self.version()
            state["old_hash"] = online_hash(self.domain)
            state["new_hash"] = hashlib.sha256((self.folder / "services/maozai-ops/dist/app.js").read_bytes()).hexdigest()
        self.state = state
        self.ready(self.base)
        with sqlite3.connect((self.home / "hub.db").as_uri() + "?mode=ro", uri=True) as db:
            for _ in range(90):
                if not db.execute("SELECT 1 FROM runs WHERE state='claimed' LIMIT 1").fetchone():
                    break
                time.sleep(1)
            else:
                raise RuntimeError("busy")
        require(git(previous, "ls-remote", "origin", "refs/heads/main").split()[0] == self.target)
        save(self.marker, state)

    def switch(self, folder, revision):
        require(git(folder, "rev-parse", "HEAD") == revision)
        require(self.link.resolve() in (self.folder, Path(self.state["previous"])))
        config = read(self.private)
        require(config["development"]["revision"] in (self.target, self.base))
        config["development"].update(source=str(self.link), revision=revision)
        temp = self.home / (".assistant-" + uuid.uuid4().hex)
        temp.symlink_to(folder)
        os.replace(temp, self.link)
        save(self.private, config)
        for name in self.cfg["agents"]:
            restart(name)

    def stage(self, phase):
        if phase == "activate":
            self.switch(self.folder, self.target)
            if self.state["web"]:
                require(self.version() == self.state["worker"])
                self.state["web_started"] = True
                save(self.marker, self.state)
                command("wrangler", "deploy", "--keep-vars", cwd=self.folder / "services/maozai-ops", timeout=170)
                self.state["new_worker"] = self.version()
                save(self.marker, self.state)
        elif phase == "restore":
            try:
                if self.state.get("web_started"):
                    current = self.version()
                    if current != self.state["worker"]:
                        require(current == self.state.get("new_worker") or
                                online_hash(self.domain) == self.state["new_hash"])
                        command("wrangler", "rollback", self.state["worker"], "-y", cwd=self.control, timeout=120)
                        require(self.version() == self.state["worker"])
            finally:
                self.switch(Path(self.state["previous"]), self.base)
        else:
            for attempt in range(8):
                try:
                    time.sleep(3)
                    self.ready(self.target if phase == "health" else self.base)
                    return
                except Exception:
                    if attempt == 7:
                        raise

    def run(self, recover_only=False):
        interrupted = self.marker.exists()
        if recover_only and not interrupted:
            return None
        if interrupted:
            self.state = read(self.marker)
            require(self.state["base"] == self.base and self.state["revision"] == self.target
                    and self.state["tree"] == self.tree)
            if "receipt" in self.state:
                return self.state["receipt"]
        else:
            self.prepare()
        result, phase = transaction(self, interrupted)
        receipt = {"result": result, "stage": phase, "healthy": result != "incident",
                   "revision": {"live": self.target, "rolled_back": self.base}.get(result)}
        self.state["receipt"] = receipt
        save(self.marker, self.state)
        return receipt


if __name__ == "__main__":
    os.umask(0o077)
    file, base, target, tree, *options = sys.argv[1:]
    require(options in ([], ["--recover-only"]))
    require(all(re.fullmatch("[a-f0-9]{40}", v) for v in (base, target, tree)))
    settings = read(Path(file))
    with (Path(settings["releases"]) / ".ship.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        print(json.dumps(Install(settings, base, target, tree).run(recover_only=bool(options))))
