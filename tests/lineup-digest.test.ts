import { readFileSync } from "node:fs";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildLineupDigest,
  fetchLineupDigest,
  type LineupDigest,
} from "../src/digest/lineup.js";
import { createMcpServer } from "../src/mcp/server.js";
import type { YahooApi } from "../src/mcp/types.js";
import { YahooError } from "../src/yahoo/errors.js";
import { parseAndNormalizeYahooXml } from "../src/yahoo/xml.js";

// All fixtures are synthetic XML; no live Yahoo endpoint or credential is used.
function fixture(name: string): Record<string, unknown> {
  const xml = readFileSync(
    new URL(`./fixtures/lineup-digest/${name}`, import.meta.url),
    "utf8",
  );
  return parseAndNormalizeYahooXml(xml) as Record<string, unknown>;
}

const TEAM = "499.l.90210.t.3";

interface Calls {
  gets: string[];
  writes: string[];
}

/** Route GET paths to fixtures; any write attempt is recorded and rejected. */
function fixtureApi(
  routes: Record<string, string | Error>,
  calls: Calls,
): YahooApi {
  const write = (method: string) => (path: string) => {
    calls.writes.push(`${method} ${path}`);
    return Promise.reject(new Error("writes are forbidden in digest tests"));
  };
  return {
    get: (path) => {
      calls.gets.push(path);
      const route = routes[path];
      if (route === undefined)
        return Promise.reject(
          new YahooError("not_found", `No synthetic fixture for ${path}`, {
            status: 404,
          }),
        );
      if (route instanceof Error) return Promise.reject(route);
      return Promise.resolve({ status: 200, data: fixture(route) });
    },
    post: write("POST"),
    put: write("PUT"),
    delete: write("DELETE"),
  };
}

const fullRoutes = {
  "league/499.l.90210": "league.xml",
  "league/499.l.90210/settings": "settings.xml",
  [`team/${TEAM}/roster;week=10`]: "roster-week10.xml",
  [`team/${TEAM}/matchups;weeks=10`]: "matchups-week10.xml",
};

function flagsOf(digest: LineupDigest) {
  return digest.flags.map((f) => ({
    kind: f.kind,
    severity: f.severity,
    position: f.position,
    playerKey: f.playerKey,
    benchAlternatives: f.benchAlternatives,
  }));
}

function missingFields(digest: LineupDigest) {
  return digest.missingData.map((m) =>
    [m.scope, m.subject, m.field].filter(Boolean).join(":"),
  );
}

describe("weekly lineup digest", () => {
  it("summarizes a synthetic week with flags and eligible bench alternatives", async () => {
    const calls: Calls = { gets: [], writes: [] };
    const digest = await fetchLineupDigest(fixtureApi(fullRoutes, calls), TEAM);

    expect(calls.writes).toEqual([]);
    expect([...calls.gets].sort()).toEqual(Object.keys(fullRoutes).sort());
    expect(digest).toMatchObject({
      readOnly: true,
      teamKey: TEAM,
      leagueKey: "499.l.90210",
      teamName: "Synthetic Sliders",
      season: "2026",
      week: 10,
      weekSource: "league_current_week",
      matchup: {
        opponentTeamKey: "499.l.90210.t.7",
        opponentName: "Synthetic Rivals",
        status: "preevent",
        isPlayoffs: false,
        teamProjectedPoints: 101.5,
      },
    });
    expect(digest.starters.map((p) => p.playerKey)).toEqual([
      "499.p.1",
      "499.p.2",
      "499.p.3",
      "499.p.4",
      "499.p.5",
      "499.p.6",
      "499.p.7",
    ]);
    expect(digest.bench.map((p) => p.playerKey)).toEqual([
      "499.p.8",
      "499.p.9",
      "499.p.10",
    ]);
    expect(digest.reserve.map((p) => p.playerKey)).toEqual(["499.p.11"]);
    expect(digest.slots.find((s) => s.position === "RB")).toEqual({
      position: "RB",
      capacity: 2,
      starting: true,
      filled: ["499.p.4"],
      open: 1,
    });

    expect(flagsOf(digest)).toEqual([
      {
        kind: "empty_slot",
        severity: "warning",
        position: "RB",
        playerKey: undefined,
        benchAlternatives: ["499.p.8"],
      },
      {
        kind: "empty_slot",
        severity: "warning",
        position: "DEF",
        playerKey: undefined,
        benchAlternatives: undefined,
      },
      {
        kind: "starter_on_bye",
        severity: "warning",
        position: "QB",
        playerKey: "499.p.1",
        benchAlternatives: ["499.p.9"],
      },
      {
        kind: "starter_injury_status",
        severity: "notice",
        position: "WR",
        playerKey: "499.p.3",
        benchAlternatives: undefined,
      },
      {
        kind: "starter_injury_status",
        severity: "warning",
        position: "RB",
        playerKey: "499.p.4",
        benchAlternatives: ["499.p.8"],
      },
      {
        kind: "starter_locked",
        severity: "notice",
        position: "RB",
        playerKey: "499.p.4",
        benchAlternatives: undefined,
      },
    ]);
    // Juliet Receiver is on bye in week 10, so is never offered.
    expect(JSON.stringify(digest.flags)).not.toContain("499.p.10");

    expect(missingFields(digest)).toEqual([
      "player:499.p.5:bye_weeks",
      "player:499.p.7:eligible_positions",
      "roster:player_projected_points",
      "roster:player_points",
      "matchup:team_projected_points",
    ]);
    for (const item of digest.missingData) {
      expect(item.explanation.length).toBeGreaterThan(10);
      expect(item.impact.length).toBeGreaterThan(10);
    }
    expect(
      digest.missingData.find((m) => m.field === "player_projected_points")
        ?.explanation,
    ).toBe("Yahoo included projected points for only 2 of 11 players.");
    expect(digest.notice).toContain(
      "No lineup change was proposed or submitted",
    );
    expect(digest.attribution).toContain("Yahoo Fantasy");
  });

  it("explains missing league, settings, and matchup data instead of failing", async () => {
    const calls: Calls = { gets: [], writes: [] };
    const api = fixtureApi(
      {
        "league/499.l.90210": "league-no-week.xml",
        "league/499.l.90210/settings": new YahooError(
          "network",
          "synthetic network failure",
        ),
        [`team/${TEAM}/roster`]: "roster-sparse.xml",
        [`team/${TEAM}/matchups`]: new YahooError(
          "upstream",
          "synthetic upstream failure",
          { status: 503 },
        ),
      },
      calls,
    );
    const digest = await fetchLineupDigest(api, TEAM);

    expect(calls.writes).toEqual([]);
    expect(calls.gets).toContain(`team/${TEAM}/roster`);
    expect(digest.week).toBeUndefined();
    expect(digest.weekSource).toBe("unknown");
    expect(digest.slots).toEqual([]);
    expect(digest.flags).toEqual([]);
    expect(digest.bench.map((p) => p.playerKey)).toEqual(["499.p.22"]);
    expect(missingFields(digest)).toEqual([
      "league:current_week",
      "player:499.p.22:name",
      "player:499.p.22:selected_position",
      "player:499.p.22:eligible_positions",
      "roster:player_projected_points",
      "roster:player_points",
      "settings:settings",
      "matchup:matchup",
    ]);
    const settings = digest.missingData.find((m) => m.scope === "settings");
    expect(settings?.explanation).toContain("NETWORK_ERROR");
    expect(settings?.impact).toContain("empty slots");
    const matchup = digest.missingData.find((m) => m.scope === "matchup");
    expect(matchup?.explanation).toContain("YAHOO_ERROR");
    expect(digest.summary).toContain("week unknown");
  });

  it("uses an explicit week and reports a roster for a different week", () => {
    const digest = buildLineupDigest({
      teamKey: TEAM,
      requestedWeek: 11,
      league: fixture("league.xml"),
      settings: fixture("settings.xml"),
      roster: fixture("roster-week10.xml"),
      matchups: fixture("matchups-week10.xml"),
    });
    expect(digest.week).toBe(11);
    expect(digest.weekSource).toBe("argument");
    expect(missingFields(digest)).toContain("roster:week");
    expect(missingFields(digest)).toContain("matchup:matchup");
    // Only the week-11 bye (Golf Kicker) applies; the week-10 QB bye no longer does.
    expect(
      digest.flags
        .filter((f) => f.kind === "starter_on_bye")
        .map((f) => f.playerKey),
    ).toEqual(["499.p.7"]);
  });

  it("only reports matchups involving the requested team and week", async () => {
    const calls: Calls = { gets: [], writes: [] };
    const api = fixtureApi(
      {
        ...fullRoutes,
        [`team/${TEAM}/matchups;weeks=10`]: "matchups-mixed.xml",
      },
      calls,
    );
    const digest = await fetchLineupDigest(api, TEAM);

    expect(digest.matchup).toEqual({
      status: "preevent",
      opponentTeamKey: "499.l.90210.t.7",
      opponentName: "Correct Opponent",
      teamPoints: 0,
      teamProjectedPoints: 92.5,
      opponentProjectedPoints: 87,
    });
    expect(calls.writes).toEqual([]);
  });

  it("uses the roster's week to identify the matchup when league week is missing", () => {
    const digest = buildLineupDigest({
      teamKey: TEAM,
      league: fixture("league-no-week.xml"),
      roster: fixture("roster-week10.xml"),
      matchups: fixture("matchups-mixed.xml"),
    });

    expect(digest.weekSource).toBe("unknown");
    expect(digest.matchup?.opponentName).toBe("Correct Opponent");
  });

  it("does not guess which matchup is current when the period is unknown", () => {
    const digest = buildLineupDigest({
      teamKey: TEAM,
      league: fixture("league-no-week.xml"),
      roster: fixture("roster-sparse.xml"),
      matchups: fixture("matchups-mixed.xml"),
    });

    expect(digest.matchup).toBeUndefined();
    const issue = digest.missingData.find((item) => item.scope === "matchup");
    expect(issue?.field).toBe("matchup");
    expect(issue?.explanation).toContain("multiple");
  });

  it("does not report another team's roster or warn about empty slots without roster data", () => {
    const digest = buildLineupDigest({
      teamKey: TEAM,
      requestedWeek: 10,
      roster: fixture("roster-unrelated.xml"),
      settings: fixture("settings.xml"),
    });

    expect(digest.teamName).toBe("Synthetic Sliders");
    expect(digest.starters).toEqual([]);
    expect(digest.bench).toEqual([]);
    expect(digest.reserve).toEqual([]);
    expect(digest.slots).toEqual([]);
    expect(digest.flags).toEqual([]);
    expect(missingFields(digest)).toContain("roster:roster");
  });

  it("flags ineligible and over-capacity placements", () => {
    const roster = fixture("roster-week10.xml");
    const text = JSON.stringify(roster)
      .replace(
        '"selected_position":{"coverage_type":"week","week":"10","position":"BN"}',
        '"selected_position":{"coverage_type":"week","week":"10","position":"QB"}',
      )
      .replace(
        '"selected_position":{"coverage_type":"week","week":"10","position":"W/R/T"}',
        '"selected_position":{"coverage_type":"week","week":"10","position":"TE"}',
      );
    const digest = buildLineupDigest({
      teamKey: TEAM,
      requestedWeek: 10,
      settings: fixture("settings.xml"),
      roster: JSON.parse(text) as Record<string, unknown>,
    });
    const kinds = digest.flags.map((f) => `${f.kind}:${f.position}`);
    expect(kinds).toContain("over_capacity:QB");
    expect(kinds).toContain("over_capacity:TE");
    expect(kinds).toContain("starter_ineligible:QB");
    expect(kinds).toContain("starter_ineligible:TE");
    expect(kinds).toContain("empty_slot:W/R/T");
  });
});

describe("yahoo_team_lineup_digest MCP tool", () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()));
  });
  async function client(api: YahooApi): Promise<Client> {
    const server = createMcpServer({ yahoo: api });
    const mcp = new Client({ name: "digest-test", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), mcp.connect(a)]);
    closers.push(async () => {
      await mcp.close();
      await server.close();
    });
    return mcp;
  }

  it("is annotated read-only and issues GET requests only", async () => {
    const calls: Calls = { gets: [], writes: [] };
    const mcp = await client(fixtureApi(fullRoutes, calls));
    const { tools } = await mcp.listTools();
    expect(
      tools.find((t) => t.name === "yahoo_team_lineup_digest")?.annotations,
    ).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    });
    const result = await mcp.callTool({
      name: "yahoo_team_lineup_digest",
      arguments: { teamKey: TEAM, week: 10 },
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      readOnly: true,
      week: 10,
      weekSource: "argument",
    });
    expect(calls.writes).toEqual([]);
    expect(calls.gets.length).toBe(4);
  });

  it("rejects malformed team keys without contacting Yahoo", async () => {
    const calls: Calls = { gets: [], writes: [] };
    const mcp = await client(fixtureApi(fullRoutes, calls));
    const result = await mcp.callTool({
      name: "yahoo_team_lineup_digest",
      arguments: { teamKey: "../../users;use_login=1" },
    });
    expect(result.isError).toBe(true);
    expect(calls).toEqual({ gets: [], writes: [] });
  });

  it("returns an actionable error when the roster itself is unavailable", async () => {
    const calls: Calls = { gets: [], writes: [] };
    const mcp = await client(
      fixtureApi(
        {
          "league/499.l.90210": "league.xml",
          [`team/${TEAM}/roster;week=10`]: new YahooError(
            "authentication",
            "synthetic expired token",
            { status: 401 },
          ),
        },
        calls,
      ),
    );
    const result = await mcp.callTool({
      name: "yahoo_team_lineup_digest",
      arguments: { teamKey: TEAM },
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { code: "AUTH_REQUIRED" },
    });
    expect(calls.writes).toEqual([]);
  });
});
