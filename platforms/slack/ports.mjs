export { renderSlackA2ui as render } from "./ui.mjs";
export async function connect(...args) {
  return (await import("./main.mjs")).connect(...args);
}
