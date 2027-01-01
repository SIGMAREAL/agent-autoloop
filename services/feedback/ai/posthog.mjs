import { lstatSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
const origin = "https://us.posthog.com",
  project = "783473";
const numeric = z.string().regex(/^[1-9]\d{0,14}$/);
const uuid = z.string().uuid();
const text = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[^\p{C}]+$/u);
const metadata = z
  .object({ name: text.optional(), description: text.optional() })
  .strict()
  .refine((v) => Object.keys(v).length > 0);
const scope = z
  .object({ percent: z.number().min(0).max(100), cohort: z.number().int().positive().safe().optional() })
  .strict()
  .refine((v) => v.percent > 0 || !v.cohort);
const targets = z.object({ macos: scope, windows: scope }).strict();
const named = (path, title, right = "reports", schema = metadata) => ({
  path,
  title,
  right: "analytics",
  fields: ["id", "name", "description", "last_modified_at"],
  edit: { right, schema },
});
const resources = {
  cohorts: {
    ...named("cohorts", "分群", "cohorts"),
    fields: ["id", "name", "description", "is_static", "count", "last_calculation", "is_calculating"],
  },
  members: {
    path: "cohorts",
    title: "静态分群成员",
    right: "detail",
    fields: ["id", "uuid", "name"],
    edit: { right: "membership", schema: z.object({ personId: uuid, included: z.boolean() }).strict() },
  },
  persons: {
    path: "persons",
    title: "用户属性",
    right: "detail",
    fields: ["id", "uuid", "name", "distinct_ids"],
    edit: {
      right: "properties",
      schema: z
        .object({
          property: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/),
          value: z.union([text, z.boolean(), z.number().finite()]),
        })
        .strict(),
    },
  },
  flags: { path: "feature_flags", right: "targets", fields: ["id", "name", "key", "active", "filters"] },
  rollouts: {
    right: "analytics",
    title: "桌面端灰度",
    edit: { right: "rollouts", schema: z.object({ targets }).strict() },
  },
  dashboards: named("dashboards", "看板"),
  insights: {
    ...named("insights", "分析报告"),
    fields: ["id", "name", "description", "short_id", "last_refresh", "filters"],
  },
  experiments: {
    ...named("experiments", "实验", "experiments", z.object({ name: text }).strict()),
    fields: ["id", "name", "start_date", "end_date", "feature_flag_key"],
  },
  replays: {
    path: "session_recordings",
    right: "replay",
    fields: ["id", "start_time", "end_time", "recording_duration"],
  },
  errorRules: {
    ...named("error_tracking/assignment_rules", "错误分配规则", "errors", z.object({ disabled: z.boolean() }).strict()),
    fields: ["id", "name", "disabled"],
  },
  events: { right: "analytics", dimension: "event" },
  errors: { right: "analytics", dimension: "properties.$exception_type", event: "$exception" },
  exposures: {
    right: "analytics",
    dimension: "properties.$feature, properties.$feature_flag_response",
    event: "$feature_flag_called",
  },
};
function key(file) {
  if (!file) throw Error("credential_required");
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077 || stat.size > 4096)
    throw Error("private_key_required");
  return z.string().regex(/^\S+$/).parse(readFileSync(file, "utf8").trim());
}
function keys(config, write) {
  const read = key(config.readKeyFile);
  if (!write) return { read };
  const change = key(config.writeKeyFile);
  if (read === change) throw Error("separate_keys_required");
  return { read, change };
}
async function send(url, headers, method = "GET", body) {
  const response = await fetch(url, {
    method,
    headers: { ...headers, "Content-Type": "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw Error(response.status === 403 ? "service_scope_missing" : "service_unavailable");
  if (response.status === 204) return {};
  return response.json();
}
const api = (token, path, method, body) =>
  send(origin + "/api/projects/" + project + "/" + path, { Authorization: "Bearer " + token }, method, body);
const link = (path) => origin + "/project/" + project + "/" + path;
function select(row, fields) {
  return Object.fromEntries(
    fields
      .filter(
        (k) => Object.hasOwn(row, k) && !/password|token|secret|cookie|authorization|credential|privatekey/i.test(k),
      )
      .map((k) => [k, row[k]]),
  );
}
function person(row, config) {
  return {
    ...select(row, resources.persons.fields),
    properties: select(row.properties ?? {}, config.visibleProperties ?? ["email", "name"]),
  };
}
function identity(resource, id) {
  return (
    resource === resources.persons || resource === resources.errorRules || resource === resources.replays
      ? uuid
      : numeric
  ).parse(id);
}
function host(config, body) {
  const port = z.number().int().min(1024).max(65535).parse(config.rolloutPort);
  return send(
    "http://127.0.0.1:" + port + "/api/rollouts",
    body ? { "x-petwins-build-token": key(config.rolloutTokenFile) } : {},
    body ? "POST" : "GET",
    body,
  );
}
async function query(config, res, { id, days, event, search }) {
  if (
    (search && res !== resources.persons) ||
    (days && !res.dimension) ||
    (event && res !== resources.events) ||
    (id && res.dimension) ||
    (search && id)
  )
    throw Error("invalid_filter");
  if (res === resources.rollouts) {
    const list = await host(config);
    return {
      rows: list.filter((v) => !id || v.id === id).map((v) => select(v, ["id", "title", "targets"])),
      url: link("feature_flags"),
    };
  }
  const { read } = keys(config);
  if (res.dimension) {
    const filter =
      res.event ??
      (event &&
        z
          .string()
          .regex(/^[\w$. -]+$/)
          .parse(event));
    const sql =
      "SELECT " +
      res.dimension +
      ", count(), uniqExact(person_id) FROM events WHERE timestamp >= now() - INTERVAL " +
      (days ?? 7) +
      " DAY" +
      (filter ? " AND event = '" + filter + "'" : "") +
      " GROUP BY " +
      res.dimension +
      " ORDER BY count() DESC LIMIT 51";
    const data = await api(read, "query/", "POST", { query: { kind: "HogQLQuery", query: sql }, refresh: "blocking" });
    return {
      columns: data.columns,
      rows: data.results.slice(0, 50),
      more: data.results.length > 50,
      days: days ?? 7,
      url: link("activity/explore"),
    };
  }
  const members = res === resources.members;
  if (members || id) identity(res, id);
  if (res === resources.persons && !id && !search) throw Error("person_search_required");
  const single = id && !members;
  const path = res.path + "/" + (id ? id + "/" : "") + (members ? "persons/" : "");
  const data = await api(
    read,
    path + (single ? "" : "?limit=21" + (search ? "&search=" + encodeURIComponent(search) : "")),
  );
  const rows = single ? [data] : Array.isArray(data) ? data : data.results;
  const page =
    {
      session_recordings: "replay",
      persons: "persons",
      dashboards: "dashboard",
      insights: "insights",
      cohorts: "cohorts",
      feature_flags: "feature_flags",
      experiments: "experiments",
    }[res.path] ?? "error_tracking";
  return {
    rows: rows.slice(0, 20).map((r) => {
      const row = res === resources.persons ? person(r, config) : select(r, res.fields);
      if (res === resources.insights) row.filters = { insight: r.filters?.insight };
      return row;
    }),
    more: !!data.next || rows.length > 20,
    url: link(page + (id ? "/" + (res === resources.insights ? encodeURIComponent(data.short_id ?? id) : id) : "")),
  };
}
async function prepare(config, res, { id, changes }) {
  const edit = res.edit.schema.parse(changes);
  let readState, write;
  if (res === resources.rollouts) {
    key(config.rolloutTokenFile);
    let expected;
    readState = async () => {
      const row = (await host(config)).find((v) => v.id === id);
      expected = z.string().length(64).parse(row?.expected);
      return { title: row.title, values: { targets: targets.parse(row.targets) }, version: expected };
    };
    write = () => host(config, { id, expected, ...edit });
  } else {
    identity(res, id);
    const { read, change } = keys(config, true);
    const path = res.path + "/" + id + "/";
    readState = async () => {
      const row = await api(read, path);
      if (String(row.id) !== id && row.uuid !== id) throw Error("identity_mismatch");
      const title = row.name ?? id;
      if (res === resources.members) {
        if (!row.is_static) throw Error("static_cohort_required");
        const list = await api(read, path + "persons/?limit=100");
        const included = list.results.some((v) => v.uuid === edit.personId || v.id === edit.personId);
        if (!included && list.next) throw Error("membership_unverified");
        return { title, values: { personId: edit.personId, included } };
      }
      if (res === resources.persons) {
        if (
          !config.writableProperties?.includes(edit.property) ||
          /password|secret|token|credential|cookie|authorization|privatekey|prototype|constructor/i.test(edit.property)
        )
          throw Error("property_not_allowed");
        return {
          title,
          values: {
            property: edit.property,
            value: z.union([text, z.boolean(), z.number(), z.null()]).parse(row.properties?.[edit.property] ?? null),
          },
        };
      }
      return { title, values: Object.fromEntries(Object.keys(edit).map((k) => [k, row[k] ?? null])) };
    };
    write = () => {
      if (res === resources.members)
        return edit.included
          ? api(change, path + "add_persons_to_static_cohort/", "PATCH", { person_ids: [edit.personId] })
          : api(change, path + "remove_person_from_static_cohort/", "PATCH", { person_id: edit.personId });
      if (res === resources.persons)
        return api(change, path + "update_property/", "POST", { key: edit.property, value: edit.value });
      return api(change, path, "PATCH", edit);
    };
  }
  const state = await readState();
  if (isDeepStrictEqual(state.values, edit)) throw Error("already_applied");
  return {
    label: "PostHog · " + res.title + " · " + state.title,
    before: state.values,
    after: edit,
    version: state.version,
    apply: async () => {
      await write();
      if (!isDeepStrictEqual((await readState()).values, edit)) throw Error("verification_failed");
    },
  };
}
export const posthog = {
  resources,
  query,
  prepare,
  roles: {
    operations: ["analytics"],
    developer: ["analytics"],
    admin: ["analytics", "detail", "targets", "membership", "cohorts", "reports"],
  },
};
