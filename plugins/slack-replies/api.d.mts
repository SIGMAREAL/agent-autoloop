export function privateConfig(path: string): any;
export function slackApi(token: string, fetchImpl?: typeof fetch): (method: string, data?: any) => Promise<any>;
export class SlackSender {
  constructor(config: {
    stateDir: string;
    channelId: string;
    botUserId: string;
    botId?: string;
    api: (method: string, data?: any) => Promise<any>;
  });
  send(key: string, payload: any, ref?: string | null): Promise<string>;
}
