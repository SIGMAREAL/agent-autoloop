// The one-second heuristic dropped slow signups, counted quick logins, and included temporary guests.
import { test } from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { invitationQuery } from "../invitation-stats.mjs";
import { validateReadQuery } from "../production-data.mjs";

const hasPostgres = spawnSync("initdb", ["--version"]).status === 0 && process.getuid?.() !== 0;
test(
  "live SQL attributes redemptions by audited signup order before deduplicating merged identities",
  { skip: !hasPostgres },
  (t) => {
    const dir = mkdtempSync(join(tmpdir(), "inv-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const run = (cmd, args, input) => execFileSync(cmd, args, { cwd: dir, input, encoding: "utf8" });
    run("initdb", ["-D", "data", "--no-sync", "-U", "owner", "-A", "trust", "-E", "UTF8", "--locale=C"]);
    const fixture = `CREATE ROLE reporter LOGIN;
    CREATE SCHEMA auth;
    CREATE TABLE auth.audit_log_entries(created_at timestamptz, payload jsonb);
    CREATE TABLE public.petwins_invitation_codes(id int,code text);
    CREATE TABLE public.petwins_invitation_redemptions(id int, invitation_code_id int, user_id text, device_id text, redeemed_at timestamptz, context text);
    CREATE TABLE public.petwins_users(id text,created_at timestamptz,primary_provider text,account_state text,merged_into_user_id text,deleted_at timestamptz,display_name text,phone text,email text);
    CREATE TABLE public.petwins_oauth_login_states(provider text,status text,device_id text,callback_consumed_at timestamptz,completed_at timestamptz,result_json jsonb);
    CREATE TABLE public.petwins_analytics_user_flags(user_id text,is_test boolean);
    CREATE FUNCTION public.petwins_invitation_canonical_user(text) RETURNS text LANGUAGE sql AS
      $$ SELECT coalesce(merged_into_user_id,id) FROM public.petwins_users WHERE id=$1 $$;
    GRANT SELECT ON public.petwins_users,public.petwins_analytics_user_flags,public.petwins_invitation_redemptions,public.petwins_invitation_codes TO reporter;
    INSERT INTO public.petwins_invitation_codes VALUES (1,'AAA'),(2,'BBB'),(3,'EMPTY');
    INSERT INTO public.petwins_users(id,created_at,primary_provider,account_state,merged_into_user_id)
    SELECT u,'2026-01-01 00:00Z',case u when 'guest' then 'cat-fixture' when 'oauth' then 'wechat' else 'phone' end,
      'active',case when u='alias' then 'slow' end
    FROM unnest(array['slow','alias','quick','guest','test','missing','later','oauth']) u;
    INSERT INTO public.petwins_analytics_user_flags VALUES('test',true);
    INSERT INTO public.petwins_invitation_redemptions
    SELECT i,c,u,'d','2026-01-01 00:00Z'::timestamptz + delay * interval '1 millisecond',ctx FROM (VALUES
      (1,1,'slow',6500,'auth'),(2,2,'alias',5000,'auth'),(3,2,'quick',500,'auth'),
      (4,1,'guest',200,'first_pet_bootstrap'),(5,1,'test',300,'auth'),(6,2,'missing',450,'auth'),
      (7,1,'later',400,'first_pet_bootstrap'),(8,1,'oauth',2900,'auth'),
      (9,2,'oauth',8500,'first_pet_bootstrap')) t(i,c,u,delay,ctx);
    INSERT INTO auth.audit_log_entries SELECT '2026-01-01 00:00Z',
      jsonb_build_object('action','user_signedup','actor_id','admin','traits',jsonb_build_object('user_id',id,'provider','phone'))
      FROM public.petwins_users WHERE primary_provider='phone' AND id!='missing';
    INSERT INTO auth.audit_log_entries SELECT CASE WHEN id='quick' THEN '2026-01-01 00:00:00.25Z' ELSE '2026-01-01 00:00:09Z' END::timestamptz,
      jsonb_build_object('action','login','actor_id',id) FROM public.petwins_users WHERE primary_provider='phone';
    INSERT INTO public.petwins_oauth_login_states VALUES ('wechat','completed','d','2026-01-01 00:00:02Z','2026-01-01 00:00:03Z','{"user":{"userId":"oauth"},"_loginOperation":"register"}');
    `;
    const query = validateReadQuery(invitationQuery({ invitationCodes: ["AAA", "BBB", "EMPTY"] }, {}).sql);
    const view = readFileSync(new URL("../invitation-registration.sql", import.meta.url), "utf8").replaceAll(
      ':"reader"',
      "reporter",
    );
    // A single-user cluster needs no listening port or socket and exits on stdin EOF.
    const output = run(
      "postgres",
      ["--single", "-D", "data", "-j", "-c", "exit_on_error=on", "postgres"],
      `
      ${fixture}

      ${view}

      SET ROLE reporter;
      COPY (SELECT to_jsonb(q) FROM (SELECT result.*,has_schema_privilege('reporter','auth','USAGE') AS raw FROM (${query}) result) q) TO STDOUT;

    `,
    );
    const data = JSON.parse(output.match(/\{.*"totals".*\}/)[0]);
    assert.equal(data.raw, false);
    assert.equal(data.totals.accounts, 5);
    assert.equal(data.totals.signups, 2);
    assert.equal(data.totals.unverified, 1);
    assert.equal(data.totals.at_creation, 2);
    assert.equal(data.totals.guest_uses, 1);
    assert.equal(data.totals.creation_only, 1);
    assert.deepEqual(
      data.invitations.map((r) => r.signups),
      [2, 1, 0],
    );
    assert.equal(data.invitations[1].creation_only, 1);
    assert.equal(data.details.filter((d) => d.id === "oauth").length, 2);
    assert.deepEqual(Object.fromEntries(data.details.map((d) => [d.id, d.signup])), {
      slow: true,
      quick: false,
      missing: null,
      later: false,
      oauth: true,
    });
  },
);
