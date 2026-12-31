import { AssetHistory as History } from "../asset-history.mjs";
import { Attachments } from "../../../../platforms/feishu/attachments.mjs";
export class AssetHistory extends History {
  constructor(inbox, current, client) {
    client.attachments = (inbox, current) => new Attachments(inbox, current, client);
    super(inbox, current, client);
  }
}
