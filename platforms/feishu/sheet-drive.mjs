import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
export function sheetDrive({ program, profile }) {
  const cli = (stage, args, input) =>
    new Promise((resolve, reject) => {
      const child = execFile(
        program,
        [...args, "--profile", profile, "--as", "bot", "--json"],
        { timeout: 120000, maxBuffer: 4 * 1024 * 1024 },
        (error, stdout, stderr) => {
          let response;
          for (const text of [stdout, stderr]) {
            try {
              response = JSON.parse(text);
              break;
            } catch {}
          }
          if (!error && response?.ok === true && response.identity === "bot" && response.data)
            return resolve(response.data);
          const failure = response?.error;
          const denied = failure?.subtype === "app_scope_not_applied";
          reject(
            Object.assign(Error(denied ? "sheet_permission_required" : "sheet_" + stage + "_failed"), {
              rejected: denied || failure?.type === "validation",
              code: failure?.code,
              requiredScopes: denied ? failure.missing_scopes : undefined,
            }),
          );
        },
      );
      child.stdin.on("error", () => {});
      child.stdin.end(input);
    });
  const api = (stage, method, path, body, bytes) =>
    cli(
      stage,
      [
        "api",
        method,
        "/open-apis/" + path,
        ...(body ? ["--data", JSON.stringify(body)] : []),
        ...(bytes ? ["--file", "file=-"] : []),
      ],
      bytes,
    );
  return {
    async upload(name, bytes) {
      const r = await api(
        "upload",
        "POST",
        "drive/v1/medias/upload_all",
        {
          file_name: name,
          parent_type: "ccm_import_open",
          size: String(bytes.length),
          extra: JSON.stringify({ file_extension: name.split(".").at(-1).toLowerCase(), obj_type: "sheet" }),
        },
        bytes,
      );
      if (!r.file_token) throw Error("sheet_upload_failed");
      return r.file_token;
    },
    async create(file_token, file_name, file_extension) {
      const r = await api("create", "POST", "drive/v1/import_tasks", {
        file_token,
        file_name,
        file_extension,
        type: "sheet",
        point: { mount_key: "", mount_type: 1 },
      });
      return r.ticket;
    },
    async result(ticket) {
      for (let n = 0; n < 30; n++) {
        const { result } = await api("poll", "GET", "drive/v1/import_tasks/" + encodeURIComponent(ticket));
        if (result?.job_status === 0) return result;
        if (!Number.isInteger(result?.job_status)) throw Error("sheet_poll_failed");
        if (![1, 2].includes(result.job_status)) throw Error("sheet_import_failed");
        await delay(2000);
      }
      throw Error("sheet_import_pending");
    },
    async sheets(token) {
      return (await api("verify", "GET", "sheets/v3/spreadsheets/" + token + "/sheets/query")).sheets;
    },
    async canEdit(token, type, who) {
      const r = await cli("access", [
        "api",
        "GET",
        "/open-apis/drive/v1/permissions/" + token + "/members",
        "--params",
        JSON.stringify({ type: "sheet" }),
      ]);
      if (!Array.isArray(r.items)) throw Error("sheet_access_unconfirmed");
      return r.items.some(
        (m) => m.member_type === type && m.member_id === who && ["edit", "full_access"].includes(m.perm),
      );
    },
    grant: (token, type, who) =>
      cli("grant", [
        "drive",
        "+member-add",
        "--type",
        "sheet",
        "--token",
        token,
        "--member-type",
        type,
        "--member-id",
        who,
        "--perm",
        "edit",
        "--yes",
      ]),
  };
}
