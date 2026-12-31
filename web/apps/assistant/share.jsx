import { shareFiles } from "@maozai/api-client";
import { Library } from "@maozai/templates/resource";
import { describe } from "@maozai/templates/catalog";
import { installDesign, pageResolver, pageSurface } from "@maozai/a2ui";

export async function share(root) {
  const files = shareFiles(location.pathname, root.querySelectorAll("a[data-size]")).map(({ path, size, url }) =>
    describe(path, size, url),
  );
  const missing = root.querySelector("[data-state]")?.dataset.state === "404";
  const expires = Number(root.querySelector("[data-expires]").dataset.expires);
  const spec = pageSurface(location.origin, "assets", ["Library"], { Library: { files, expires } });
  const resolve = pageResolver(location.origin, "assets");
  const { Library: payload } = await resolve(spec);
  installDesign("assets");
  return <Library payload={payload} missing={missing} />;
}
