import { driver } from "../../platforms/core/policy.mjs";
import { AssetSetup, publisher } from "./asset-setup.mjs";
const port = await driver(process.env.FEEDBACK_EVENT_TYPE);
await port.start({ AssetSetup, publisher });
