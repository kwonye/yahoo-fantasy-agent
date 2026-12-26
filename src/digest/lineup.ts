import { named, object, scalar, values } from "../agent/context.js";
import { normalizeError } from "../mcp/helpers.js";
import type { YahooApi } from "../mcp/types.js";

/**
 * Read-only weekly lineup digest.
 *
 * The digest summarizes what Yahoo returned for one team and week, flags
 * lineup concerns, and explains every piece of data it could not evaluate.
 * It issues GET requests only and never proposes or submits lineup changes.
 */

type Obj = Record<string, unknown>;

export interface DigestMissingData {
  readonly scope: "league" | "settings" | "roster" | "matchup" | "player";
  readonly subject?: string;
  readonly field: string;
  readonly explanation: string;
  readonly impact: string;
}

export interface DigestPlayer {
  readonly playerKey: string;
  readonly name: string;
  readonly nflTeam?: string;
  readonly selectedPosition?: string;
  readonly eligiblePositions: readonly string[];
  readonly byeWeek?: number;
  readonly status?: string;
  readonly statusDetail?: string;
  readonly locked: boolean;
  readonly points?: number;
  readonly projectedPoints?: number;
}

export interface DigestSlot {
  readonly position: string;
  readonly capacity: number;
  readonly starting: boolean;
  readonly filled: readonly string[];
  readonly open: number;
}

export type DigestFlagKind =
  | "empty_slot"
  | "starter_on_bye"
  | "starter_injury_status"
  | "starter_ineligible"
  | "over_capacity"
  | "starter_locked";

export interface DigestFlag {
  readonly kind: DigestFlagKind;
  readonly severity: "warning" | "notice";
  readonly position?: string;
  readonly playerKey?: string;
  readonly message: string;
  /** Unlocked bench players Yahoo lists as eligible; considerations only. */
  readonly benchAlternatives?: readonly string[];
}

export interface LineupDigest {
  readonly readOnly: true;
  readonly teamKey: string;
  readonly leagueKey: string;
  readonly teamName?: string;
  readonly season?: string;
  readonly week?: number;
  readonly weekSource: "argument" | "league_current_week" | "unknown";
  readonly matchup?: {
    readonly opponentTeamKey?: string;
    readonly opponentName?: string;
    readonly status?: string;
    readonly isPlayoffs?: boolean;
    readonly teamPoints?: number;
    readonly teamProjectedPoints?: number;
    readonly opponentPoints?: number;
    readonly opponentProjectedPoints?: number;
  };
  readonly slots: readonly DigestSlot[];
  readonly starters: readonly DigestPlayer[];
  readonly bench: readonly DigestPlayer[];
  readonly reserve: readonly DigestPlayer[];
  readonly flags: readonly DigestFlag[];
  readonly missingData: readonly DigestMissingData[];
  readonly summary: string;
  readonly notice: string;
  readonly attribution: string;
}

export interface LineupDigestSources {
  readonly teamKey: string;
  readonly requestedWeek?: number | undefined;
  readonly league?: Obj | undefined;
  readonly leagueError?: string | undefined;
  readonly settings?: Obj | undefined;
  readonly settingsError?: string | undefined;
  readonly roster: Obj;
  readonly matchups?: Obj | undefined;
  readonly matchupsError?: string | undefined;
}

const RESERVE_POSITIONS = new Set(["IR", "IR+", "IL", "IL+", "NA"]);
const NON_STARTING = new Set(["BN", ...RESERVE_POSITIONS]);
/** Yahoo statuses that usually mean the player will not play this week. */
const UNAVAILABLE_STATUSES = new Set([
  "O",
  "IR",
  "IR-R",
  "IR-NFI",
  "PUP-R",
  "PUP-P",
  "NFI-R",
  "NFI-A",
  "SUSP",
  "D",
  "DNR",
  "COVID-19",
]);

export const LINEUP_DIGEST_NOTICE =
  "Read-only digest. No lineup change was proposed or submitted. Bench alternatives are eligibility-based considerations, not recommendations; verify news and kickoff locks before any change.";
export const YAHOO_ATTRIBUTION =
  "Fantasy data provided by Yahoo Fantasy (https://sports.yahoo.com/fantasy/).";

function num(value: unknown): number | undefined {
  const s = scalar(value);
  if (s === undefined || s.trim() === "") return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

function total(value: unknown): number | undefined {
  return num(object(value).total);
}

function eligible(player: Obj): string[] {
  return values(object(player.eligible_positions).position)
    .map(scalar)
    .filter((p): p is string => p !== undefined && p !== "");
}

function isLocked(value: Obj): boolean {
  return scalar(value.is_editable) === "0" || scalar(value.is_locked) === "1";
}

function playerName(player: Obj): string {
  const name = object(player.name);
  return (
    scalar(name.full) ??
    [scalar(name.first), scalar(name.last)].filter(Boolean).join(" ")
  );
}

function describe(player: DigestPlayer): string {
  return player.name
    ? `${player.name} (${player.playerKey})`
    : player.playerKey;
}

/** Pure digest builder over normalized Yahoo responses. */
export function buildLineupDigest(sources: LineupDigestSources): LineupDigest {
  const missing: DigestMissingData[] = [];
  const flags: DigestFlag[] = [];
  const { teamKey } = sources;
  const leagueKey = teamKey.split(".t.")[0]!;
  const league = named(sources.league, "league")[0];
  const rosterTeams = named(sources.roster, "team");
  const team = rosterTeams.find((t) => scalar(t.team_key) === teamKey);
  // Bare, already-scoped roster resources are supported, but a team wrapper
  // is authoritative: never fall through to another team's roster.
  const roster = named(rosterTeams.length ? team : sources.roster, "roster")[0];

  if (sources.leagueError !== undefined)
    missing.push({
      scope: "league",
      field: "league",
      explanation: `Yahoo league metadata could not be read: ${sources.leagueError}`,
      impact:
        "The current fantasy week and season are unknown unless a week was supplied.",
    });

  // Resolve the week.
  let week = sources.requestedWeek;
  let weekSource: LineupDigest["weekSource"] = "argument";
  if (week === undefined) {
    week = num(league?.current_week);
    weekSource = week === undefined ? "unknown" : "league_current_week";
    if (week === undefined && league !== undefined)
      missing.push({
        scope: "league",
        field: "current_week",
        explanation: "Yahoo did not report the league's current week.",
        impact:
          "Bye weeks cannot be compared and the roster reflects Yahoo's default period.",
      });
  }

  // Roster players.
  if (!roster)
    missing.push({
      scope: "roster",
      field: "roster",
      explanation: "Yahoo returned no roster resource for this team.",
      impact: "Lineup assignments and slot occupancy cannot be verified.",
    });
  const rawPlayers = named(roster, "player");
  if (roster && rawPlayers.length === 0)
    missing.push({
      scope: "roster",
      field: "players",
      explanation: "Yahoo returned a roster with no players.",
      impact: "Lineup assignments and slot occupancy cannot be verified.",
    });
  const rosterWeek = num(object(roster).week);
  if (week !== undefined && rosterWeek !== undefined && rosterWeek !== week)
    missing.push({
      scope: "roster",
      field: "week",
      explanation: `Yahoo returned the week ${rosterWeek} roster instead of week ${week}.`,
      impact: "Selected positions may not reflect the requested week.",
    });

  const starters: DigestPlayer[] = [];
  const bench: DigestPlayer[] = [];
  const reserve: DigestPlayer[] = [];
  let projectionsSeen = 0;
  let pointsSeen = 0;
  for (const raw of rawPlayers) {
    const playerKey = scalar(raw.player_key);
    if (!playerKey) {
      missing.push({
        scope: "player",
        field: "player_key",
        explanation: "Yahoo returned a roster entry without a player key.",
        impact: "That entry is excluded from the digest.",
      });
      continue;
    }
    const selected = scalar(object(raw.selected_position).position);
    const positions = eligible(raw);
    const bye = num(object(raw.bye_weeks).week);
    const points = total(raw.player_points);
    const projected = total(raw.player_projected_points);
    if (points !== undefined) pointsSeen++;
    if (projected !== undefined) projectionsSeen++;
    const status = scalar(raw.status);
    const statusDetail = scalar(raw.status_full) ?? scalar(raw.injury_note);
    const nflTeam = scalar(raw.editorial_team_abbr);
    const player: DigestPlayer = {
      playerKey,
      name: playerName(raw),
      eligiblePositions: positions,
      locked: isLocked(raw),
      ...(nflTeam ? { nflTeam } : {}),
      ...(selected ? { selectedPosition: selected } : {}),
      ...(bye !== undefined ? { byeWeek: bye } : {}),
      ...(status ? { status } : {}),
      ...(statusDetail ? { statusDetail } : {}),
      ...(points !== undefined ? { points } : {}),
      ...(projected !== undefined ? { projectedPoints: projected } : {}),
    };
    if (!player.name)
      missing.push({
        scope: "player",
        subject: playerKey,
        field: "name",
        explanation: "Yahoo omitted this player's name.",
        impact: "The player is identified by key only.",
      });
    if (!selected) {
      missing.push({
        scope: "player",
        subject: playerKey,
        field: "selected_position",
        explanation: "Yahoo omitted this player's selected lineup position.",
        impact:
          "The player is listed on the bench and is not counted against any slot.",
      });
    }
    if (positions.length === 0)
      missing.push({
        scope: "player",
        subject: playerKey,
        field: "eligible_positions",
        explanation: "Yahoo omitted this player's eligible positions.",
        impact:
          "Slot eligibility is not checked and the player is not offered as a bench alternative.",
      });
    if (bye === undefined)
      missing.push({
        scope: "player",
        subject: playerKey,
        field: "bye_weeks",
        explanation: "Yahoo omitted this player's bye week.",
        impact: "A bye-week conflict cannot be ruled out for this player.",
      });
    if (selected && RESERVE_POSITIONS.has(selected)) reserve.push(player);
    else if (!selected || NON_STARTING.has(selected)) bench.push(player);
    else starters.push(player);
  }
  if (rawPlayers.length > 0 && projectionsSeen === 0)
    missing.push({
      scope: "roster",
      field: "player_projected_points",
      explanation: "Yahoo did not include projected points for this roster.",
      impact:
        "Players are not ranked; the digest does not invent projections. Use host research for player outlooks.",
    });
  else if (projectionsSeen > 0 && projectionsSeen < rawPlayers.length)
    missing.push({
      scope: "roster",
      field: "player_projected_points",
      explanation: `Yahoo included projected points for only ${projectionsSeen} of ${rawPlayers.length} players.`,
      impact: "Projected totals are partial and are not compared.",
    });
  if (rawPlayers.length > 0 && pointsSeen === 0)
    missing.push({
      scope: "roster",
      field: "player_points",
      explanation:
        "Yahoo did not include scored points for this roster (common before games are played).",
      impact: "Actual weekly scoring is not summarized.",
    });

  // Roster slot limits.
  if (sources.settingsError !== undefined)
    missing.push({
      scope: "settings",
      field: "settings",
      explanation: `Yahoo league settings could not be read: ${sources.settingsError}`,
      impact:
        "Slot capacities are unknown, so empty slots and over-capacity positions are not detected.",
    });
  const rosterPositions = named(sources.settings, "roster_position");
  if (sources.settings !== undefined && rosterPositions.length === 0)
    missing.push({
      scope: "settings",
      field: "roster_positions",
      explanation: "Yahoo did not expose roster position limits.",
      impact:
        "Slot capacities are unknown, so empty slots and over-capacity positions are not detected.",
    });

  const byPosition = new Map<string, DigestPlayer[]>();
  for (const player of [...starters, ...bench, ...reserve]) {
    if (!player.selectedPosition) continue;
    const list = byPosition.get(player.selectedPosition) ?? [];
    list.push(player);
    byPosition.set(player.selectedPosition, list);
  }
  const unavailable = (p: DigestPlayer): boolean =>
    (week !== undefined && p.byeWeek === week) ||
    (p.status !== undefined && UNAVAILABLE_STATUSES.has(p.status));
  const alternativesFor = (position: string): string[] =>
    bench
      .filter(
        (p) =>
          !p.locked &&
          p.eligiblePositions.includes(position) &&
          !unavailable(p),
      )
      .map((p) => p.playerKey);
  const withAlternatives = (
    position: string,
  ): Pick<DigestFlag, "benchAlternatives"> => {
    const alternatives = alternativesFor(position);
    return alternatives.length ? { benchAlternatives: alternatives } : {};
  };

  const hasRosterPlayers = starters.length + bench.length + reserve.length > 0;
  const slots: DigestSlot[] = [];
  for (const raw of rosterPositions) {
    const position = scalar(raw.position);
    const capacity = num(raw.count);
    if (!position || capacity === undefined) {
      missing.push({
        scope: "settings",
        ...(position ? { subject: position } : {}),
        field: "roster_position",
        explanation:
          "Yahoo returned a roster position without a name or count.",
        impact: "That slot is excluded from capacity checks.",
      });
      continue;
    }
    // A missing or empty player response does not prove the lineup is empty.
    if (!hasRosterPlayers) continue;
    const startingFlag = scalar(raw.is_starting_position);
    const starting =
      startingFlag === undefined
        ? !NON_STARTING.has(position)
        : startingFlag === "1";
    const filled = (byPosition.get(position) ?? []).map((p) => p.playerKey);
    const open = Math.max(0, capacity - filled.length);
    slots.push({ position, capacity, starting, filled, open });
    if (starting && open > 0)
      flags.push({
        kind: "empty_slot",
        severity: "warning",
        position,
        message: `${open} ${position} starting slot${open === 1 ? " is" : "s are"} empty.`,
        ...withAlternatives(position),
      });
    if (filled.length > capacity)
      flags.push({
        kind: "over_capacity",
        severity: "warning",
        position,
        message: `${filled.length} players are in ${position}, which allows ${capacity}.`,
      });
  }
  const known = new Set(slots.map((s) => s.position));
  if (slots.length > 0)
    for (const [position, players] of byPosition)
      if (!known.has(position))
        flags.push({
          kind: "over_capacity",
          severity: "warning",
          position,
          message: `${players.length} player(s) are in ${position}, which this league's settings do not list.`,
        });

  for (const player of starters) {
    const position = player.selectedPosition!;
    if (week !== undefined && player.byeWeek === week)
      flags.push({
        kind: "starter_on_bye",
        severity: "warning",
        position,
        playerKey: player.playerKey,
        message: `${describe(player)} is starting at ${position} during their week ${week} bye.`,
        ...withAlternatives(position),
      });
    if (player.status !== undefined) {
      const severe = UNAVAILABLE_STATUSES.has(player.status);
      flags.push({
        kind: "starter_injury_status",
        severity: severe ? "warning" : "notice",
        position,
        playerKey: player.playerKey,
        message: `${describe(player)} is starting at ${position} with Yahoo status ${player.status}${player.statusDetail ? ` (${player.statusDetail})` : ""}.`,
        ...(severe ? withAlternatives(position) : {}),
      });
    }
    if (
      player.eligiblePositions.length > 0 &&
      !player.eligiblePositions.includes(position)
    )
      flags.push({
        kind: "starter_ineligible",
        severity: "warning",
        position,
        playerKey: player.playerKey,
        message: `${describe(player)} is in ${position} but Yahoo lists eligibility as ${player.eligiblePositions.join(", ")}.`,
      });
  }
  // Locked starters cannot be swapped; mention only when they carry another flag.
  const flagged = new Set(flags.map((f) => f.playerKey).filter(Boolean));
  for (const player of starters)
    if (player.locked && flagged.has(player.playerKey))
      flags.push({
        kind: "starter_locked",
        severity: "notice",
        position: player.selectedPosition!,
        playerKey: player.playerKey,
        message: `${describe(player)} is locked by Yahoo; this slot likely cannot change for the period.`,
      });

  // Matchup.
  let matchup: LineupDigest["matchup"];
  if (sources.matchupsError !== undefined)
    missing.push({
      scope: "matchup",
      field: "matchup",
      explanation: `Yahoo matchup data could not be read: ${sources.matchupsError}`,
      impact: "Opponent and matchup totals are not included.",
    });
  else if (sources.matchups !== undefined) {
    const matchupWeek = week ?? rosterWeek;
    const candidates = named(sources.matchups, "matchup").flatMap((data) => {
      if (matchupWeek !== undefined && num(data.week) !== matchupWeek)
        return [];
      const teams = named(data, "team");
      const own = teams.find((t) => scalar(t.team_key) === teamKey);
      return own ? [{ data, own, teams }] : [];
    });
    const [candidate] = candidates;
    const period =
      matchupWeek === undefined ? "the current period" : `week ${matchupWeek}`;
    if (!candidate)
      missing.push({
        scope: "matchup",
        field: "matchup",
        explanation: `Yahoo returned no matchup involving this team in ${period}.`,
        impact:
          "Opponent context is unavailable (for example a playoff bye, elimination, or an unscheduled week).",
      });
    else if (candidates.length > 1)
      missing.push({
        scope: "matchup",
        field: "matchup",
        explanation: `Yahoo returned multiple possible matchups for this team in ${period}.`,
        impact: "No single opponent or matchup total can be reported.",
      });
    else {
      const { data: found, own, teams } = candidate;
      const opponent = teams.find((t) => {
        const key = scalar(t.team_key);
        return key !== undefined && key !== "" && key !== teamKey;
      });
      const opponentTeamKey = scalar(opponent?.team_key);
      const opponentName = scalar(opponent?.name);
      const status = scalar(found.status);
      const teamPoints = total(own.team_points);
      const teamProjectedPoints = total(own.team_projected_points);
      const opponentPoints = total(opponent?.team_points);
      const opponentProjectedPoints = total(opponent?.team_projected_points);
      matchup = {
        ...(opponentTeamKey ? { opponentTeamKey } : {}),
        ...(opponentName ? { opponentName } : {}),
        ...(status ? { status } : {}),
        ...(found.is_playoffs !== undefined
          ? { isPlayoffs: scalar(found.is_playoffs) === "1" }
          : {}),
        ...(teamPoints !== undefined ? { teamPoints } : {}),
        ...(teamProjectedPoints !== undefined ? { teamProjectedPoints } : {}),
        ...(opponentPoints !== undefined ? { opponentPoints } : {}),
        ...(opponentProjectedPoints !== undefined
          ? { opponentProjectedPoints }
          : {}),
      };
      if (!opponent)
        missing.push({
          scope: "matchup",
          field: "opponent",
          explanation: "Yahoo's matchup did not identify an opponent team.",
          impact: "Opponent context is unavailable.",
        });
      if (
        teamProjectedPoints === undefined ||
        opponentProjectedPoints === undefined
      )
        missing.push({
          scope: "matchup",
          field: "team_projected_points",
          explanation: "Yahoo did not include projected totals for both teams.",
          impact: "The matchup outlook is not compared numerically.",
        });
    }
  }

  const warnings = flags.filter((f) => f.severity === "warning").length;
  const summary = [
    `${starters.length} starter(s), ${bench.length} bench, ${reserve.length} reserve`,
    week === undefined ? "week unknown" : `week ${week}`,
    `${warnings} warning(s), ${flags.length - warnings} notice(s)`,
    `${missing.length} missing-data item(s)`,
  ].join("; ");
  const teamName = scalar(team?.name);
  const season = scalar(league?.season);
  return {
    readOnly: true,
    teamKey,
    leagueKey,
    ...(teamName ? { teamName } : {}),
    ...(season ? { season } : {}),
    ...(week !== undefined ? { week } : {}),
    weekSource,
    ...(matchup ? { matchup } : {}),
    slots,
    starters,
    bench,
    reserve,
    flags,
    missingData: missing,
    summary,
    notice: LINEUP_DIGEST_NOTICE,
    attribution: YAHOO_ATTRIBUTION,
  };
}

function failure(error: unknown): string {
  const normalized = normalizeError(error);
  return `${normalized.code}: ${normalized.message}`;
}

/**
 * Fetch the Yahoo resources for a digest using GET requests only. The roster
 * is required; league, settings, and matchup failures become missing-data
 * explanations rather than failing the whole digest.
 */
export async function fetchLineupDigest(
  api: Pick<YahooApi, "get">,
  teamKey: string,
  requestedWeek?: number,
): Promise<LineupDigest> {
  const leagueKey = teamKey.split(".t.")[0]!;
  const settle = async (
    path: string,
  ): Promise<{ data?: Obj; error?: string }> => {
    try {
      return { data: object((await api.get(path)).data) };
    } catch (error) {
      return { error: failure(error) };
    }
  };
  const [league, settings] = await Promise.all([
    settle(`league/${leagueKey}`),
    settle(`league/${leagueKey}/settings`),
  ]);
  const week =
    requestedWeek ?? num(named(league.data, "league")[0]?.current_week);
  const suffix = week === undefined ? "" : `;week=${week}`;
  const weeks = week === undefined ? "" : `;weeks=${week}`;
  const [roster, matchups] = await Promise.all([
    api.get(`team/${teamKey}/roster${suffix}`),
    settle(`team/${teamKey}/matchups${weeks}`),
  ]);
  return buildLineupDigest({
    teamKey,
    requestedWeek,
    league: league.data,
    leagueError: league.error,
    settings: settings.data,
    settingsError: settings.error,
    roster: object(roster.data),
    matchups: matchups.data,
    matchupsError: matchups.error,
  });
}
