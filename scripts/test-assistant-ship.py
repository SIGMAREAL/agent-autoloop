# A failed health probe or restart during a release must restore the old version before reporting success.
import importlib.util
from pathlib import Path
import unittest
import tempfile

spec = importlib.util.spec_from_file_location("ship", Path(__file__).with_name("assistant-ship.py"))
ship = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ship)


class Fake:
    def __init__(self):
        self.events = []
        self.fail = set()

    def stage(self, phase):
        self.events.append(phase)
        if phase in self.fail:
            raise RuntimeError(phase)


class Tests(unittest.TestCase):
    def test_failure(self):
        fake = Fake()
        fake.fail.add("health")
        self.assertEqual(ship.transaction(fake), ("rolled_back", "health"))
        self.assertEqual(fake.events[-2:], ["restore", "check_previous"])

    def test_interruption(self):
        fake = Fake()
        self.assertEqual(ship.transaction(fake, True)[0], "rolled_back")
        self.assertEqual(fake.events, ["restore", "check_previous"])

    def test_rollback_failure(self):
        fake = Fake()
        fake.fail.update(["activate", "check_previous"])
        self.assertEqual(ship.transaction(fake)[0], "incident")

    def test_local_recovery_never_begins_a_fresh_deploy(self):
        with tempfile.TemporaryDirectory() as tmp:
            install = ship.Install(dict(config=tmp, app=tmp, releases=tmp, template=tmp, origin=""), "a", "b", "c")
            events = []
            install.stage = events.append
            self.assertIsNone(install.run(recover_only=True))
            state = dict(base="a", revision="b", tree="wrong")
            ship.save(install.marker, state)
            with self.assertRaises(RuntimeError):
                install.run(recover_only=True)
            self.assertEqual(events, [])
            state["tree"] = "c"
            ship.save(install.marker, state)
            self.assertEqual(install.run(recover_only=True)["result"], "rolled_back")
            self.assertEqual(install.run(recover_only=True)["revision"], "a")
            self.assertEqual(events, ["restore", "check_previous"])

    def test_identify_health_probes_without_passing_credentials(self):
        for path in ("/api", "/app.js"):
            request = ship.edge_request("https://example.org", path, {"op":"view"} if path == "/api" else None)
            self.assertEqual(request.get_header("User-agent"), "Petwins-Assistant-Health/1.0")
            self.assertIsNone(request.get_header("Authorization"))
            self.assertEqual(request.get_method(), "POST" if path == "/api" else "GET")
            self.assertEqual(request.full_url, "https://example.org" + path)

    def test_ok(self):
        fake = Fake()
        self.assertEqual(ship.transaction(fake)[0], "live")
        self.assertEqual(fake.events, ["activate", "health"])


if __name__ == "__main__":
    unittest.main()
