import { pathToFileURL } from 'url';

const BOT_COLORS = ['#FF9500', '#AF52DE', '#34C759', '#FF2D55', '#5AC8FA'];
const MARK_NAMES = ['Start', 'WP2', 'WP3', 'WP1', 'WP2', 'Finish'];

let physMod: any = null;
async function getPhys() {
  if (!physMod) physMod = await import(pathToFileURL('/app/public/sailPhysics.js').href);
  return physMod;
}

export interface BotState {
  id: string; index: number; name: string; hullColor: string;
  lat: number; lon: number; hdg: number; targetHdg: number; cog: number;
  stw: number; sog: number; vmg: number; heel: number;
  aws: number; awa: number; twd: number; tws: number;
  rudOut: number; shtOut: number; rudTrimIntegral: number;
  activeWp: number; lastTackSide: number; finalTack: number;
  finalCommitted: boolean; ocs: boolean; spawned: boolean;
  polarBins: any;
  regatta: { active: boolean; legIndex: number; finished: boolean; finishTimeSec: number; ocsCount: number; prevSideSign: number | null; roundingLeg?: number; roundingStage2?: boolean };
}

export async function createBotFleet(groupId: string, count: number): Promise<BotState[]> {
  const phys = await getPhys();
  const n = Math.max(0, Math.min(5, Math.floor(count || 0)));
  return Array.from({ length: n }, (_, i) => ({
    id: `bot-${groupId}-${i + 1}`, index: i, name: `Bot ${i + 1}`, hullColor: BOT_COLORS[i % BOT_COLORS.length],
    lat: 59.286056, lon: 18.929566, hdg: 315, targetHdg: 315, cog: 315,
    stw: 0, sog: 0, vmg: 0, heel: 0, aws: 8, awa: 0, twd: 315, tws: 8,
    rudOut: 1500, shtOut: 1380, rudTrimIntegral: 0,
    activeWp: 0, lastTackSide: i % 2 === 0 ? 1 : -1, finalTack: 1,
    finalCommitted: false, ocs: false, spawned: false,
    polarBins: phys.createDefaultPolarBins(),
    regatta: { active: false, legIndex: 0, finished: false, finishTimeSec: 0, ocsCount: 0, prevSideSign: null }
  }));
}

export async function stepBotFleet(bots: BotState[], env: any): Promise<void> {
  const phys = await getPhys();
  for (const b of bots) phys.stepAutoSailboat(b, env);
}

export function formatBotTelemetry(b: BotState, groupId: string) {
  const rs = b.regatta;
  const passed = rs.finished ? MARK_NAMES.join(' -> ') : (rs.legIndex > 0 ? MARK_NAMES.slice(0, rs.legIndex).join(' -> ') : 'None (Pre-Start)');
  return {
    type: 'FLEET_TELEMETRY', groupId, userId: b.id, alias: 'AI Skipper',
    boatId: b.id, boatName: b.name, hullColor: b.hullColor, isBot: true,
    legIndex: rs.legIndex, passedMarks: passed, distToNextM: 0, vmgToNext: b.vmg, etaNextSec: 0,
    ocsPenalty: b.ocs, ocsCount: rs.ocsCount, finished: rs.finished, finishTimeSec: rs.finishTimeSec,
    ts: Date.now(),
    data: {
      activeWp: b.activeWp + 1, lat: b.lat, lon: b.lon, cog: b.cog, hdg: b.hdg,
      sog: b.sog, stw: b.stw, tws: b.tws, aws: b.aws, twd: b.twd, awa: b.awa,
      vmg: b.vmg, heel: b.heel, sheet: b.shtOut, rudder: b.rudOut, mode: 2
    }
  };
}
