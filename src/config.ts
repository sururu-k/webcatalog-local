import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface Config {
  /** classic-webcatalog.circle.ms の .ASPXAUTH クッキー値 */
  aspxauth: string;
  /** データ保存先ディレクトリ */
  dataDir: string;
  /** イベントID (C109 = 240) */
  eventId: number;
}

const HERE = new URL("..", import.meta.url).pathname;
export const ROOT = HERE.endsWith("/") ? HERE.slice(0, -1) : HERE;

export function loadConfig(): Config {
  const dataDir = process.env.WC_DATA_DIR || join(ROOT, "data");
  let aspxauth = process.env.WC_ASPXAUTH || "";
  const cfgPath = join(ROOT, "config.json");
  if (!aspxauth && existsSync(cfgPath)) {
    const j = JSON.parse(readFileSync(cfgPath, "utf8"));
    aspxauth = j.aspxauth || "";
  }
  return {
    aspxauth: aspxauth.trim().replace(/^"|"$/g, ""),
    dataDir,
    eventId: Number(process.env.WC_EVENT_ID || 240),
  };
}
