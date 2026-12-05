import {DEFAULT_AI_DIFFICULTY,isBotDifficulty,type BotDifficulty} from "./skirmish-options";
import {skirmishPreferenceKey,rememberSkirmish,rematchDifficulty} from "./skirmish-preferences";
import { readAndroidServerConfig } from "./android-server-config";
import { MATCH_CAPACITY, validMatchCapacity } from "../../spacetimedb/src/sim/capacity-policy";
import {
  DbConnection,
  type SubscriptionHandle,
} from "../module_bindings";
import type {
  Match,
  DiscoverableLobby,
  LobbySeat,
  MatchMember,
  FactionState,
  Ship,
  Structure,
  DetectedEnemyContact,
  GeminiKnownChunk,
  GeminiKnownSalvage,
  GeminiBattleShip,
  GeminiBattleStructure,
  KnownMaterialDeposit,
  OwnedMaterialBalance,
  OwnedShipRefit,
  OwnedProductionJob,
  OwnedAttackOrder,
  BattleProjectile,
  AuthoritativeCombatImpact,
  CompletedFactionStanding,
} from "../module_bindings/types";

export type ConnectionStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "error";

export type SubscriptionStatus =
  | "inactive"
  | "subscribing"
  | "applied"
  | "error";

export interface SpacetimeClientState {
  status: ConnectionStatus;
  subscriptionStatus: SubscriptionStatus;
  identity: string | null;
  error: string | null;
  matches: DiscoverableLobby[];
  myMatches: Match[];
  lobbyRoster: LobbySeat[];
  activeMatchId: bigint | null;
  activeMatch: Match | null;
  myMembership: MatchMember | null;
  myFaction: FactionState | null;
  myShips: Ship[];
  myStructures: Structure[];
  visibleEnemies: DetectedEnemyContact[];
  worldChunks: GeminiKnownChunk[];
  salvageNodes: GeminiKnownSalvage[];
  battleShips: GeminiBattleShip[];
  battleStructures: GeminiBattleStructure[];
  materialDeposits: KnownMaterialDeposit[];
  materialBalances: OwnedMaterialBalance[];
  shipRefits: OwnedShipRefit[];
  productionJobs: OwnedProductionJob[];
  attackOrders: OwnedAttackOrder[];
  battleProjectiles: BattleProjectile[];
  battleImpacts: AuthoritativeCombatImpact[];
  finalStandings: CompletedFactionStanding[];
}

export type StateListener = (state: SpacetimeClientState) => void;
export type EntityListener = () => void;

function extractSubscriptionErrorMessage(ctx: any): string {
  if (ctx?.event?.message) return String(ctx.event.message);
  if (typeof ctx?.event === "string") return ctx.event;
  if (ctx?.message) return String(ctx.message);
  if (ctx?.error?.message) return String(ctx.error.message);
  if (typeof ctx?.error === "string") return ctx.error;
  try {
    const s = JSON.stringify(ctx);
    if (s && s !== "{}") return `Subscription error: ${s}`;
  } catch {
    // ignore
  }
  return "Failed to establish authorized database subscription";
}

export class SpacetimeClient {
  private conn: DbConnection | null = null;
  private subHandle: SubscriptionHandle | null = null;
  private status: ConnectionStatus = "disconnected";
  private subscriptionStatus: SubscriptionStatus = "inactive";
  private identity: string | null = null;
  private error: string | null = null;
  private activeMatchId: bigint | null = null;
  private listeners = new Set<StateListener>();
  private entityListeners = new Set<EntityListener>();
  private refCount = 0;
  private disconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private cachedState: SpacetimeClientState;
  private connectionGeneration = 0;
  private tableCallbacksBoundConnection: DbConnection | null = null;
  private pendingCreateMatch = false;
  private quickPlayPending = false;

  readonly host: string;
  readonly database: string;
  private customTokenKey?: string;

  constructor(host?: string, database?: string, customTokenKey?: string) {
    const androidConfig = readAndroidServerConfig();
    let resolvedHost: string;
    if (host) {
      resolvedHost = host;
    } else if (androidConfig) {
      resolvedHost = androidConfig.host;
    } else if (
      typeof import.meta !== "undefined" &&
      import.meta.env?.VITE_SPACETIME_HOST
    ) {
      const envHost = import.meta.env.VITE_SPACETIME_HOST;
      // In a browser environment, if envHost is localhost/127.0.0.1 but the page is accessed
      // via a remote hostname (such as GitHub Codespaces forwarded preview *.app.github.dev),
      // localhost refers to the user's client machine rather than the codespace container.
      // In that case, use same-origin (window.location.origin) so Vite's /v1 proxy routes it.
      if (
        typeof window !== "undefined" &&
        (envHost.includes("127.0.0.1") || envHost.includes("localhost")) &&
        window.location.hostname !== "127.0.0.1" &&
        window.location.hostname !== "localhost"
      ) {
        resolvedHost = window.location.origin;
      } else {
        resolvedHost = envHost;
      }
    } else if (typeof window !== "undefined") {
      // In browser, default to same-origin so Vite's development proxy routes /v1 to local SpacetimeDB
      resolvedHost = window.location.origin;
    } else {
      // In Node.js / test environments, connect directly to local SpacetimeDB
      resolvedHost = "http://127.0.0.1:3000";
    }

    this.host = resolvedHost;
    this.database =
      database ||
      androidConfig?.database ||
      (typeof import.meta !== "undefined" &&
        import.meta.env?.VITE_SPACETIME_DATABASE) ||
      "sea-siege-dev";
    this.customTokenKey = customTokenKey;
    this.cachedState = this.computeState();
  }

  private tokenStorageKey(): string {
    return (
      this.customTokenKey ||
      `spacetimedb:auth_token:${this.host}/${this.database}`
    );
  }

  getStoredToken(): string | null {
    try {
      return localStorage.getItem(this.tokenStorageKey());
    } catch {
      return null;
    }
  }

  private setStoredToken(token: string): void {
    try {
      localStorage.setItem(this.tokenStorageKey(), token);
    } catch {
      // storage unavailable / quota exceeded
    }
  }

  clearStoredToken(): void {
    try {
      localStorage.removeItem(this.tokenStorageKey());
    } catch {
      // ignore
    }
  }

  getState(): SpacetimeClientState {
    return this.cachedState;
  }

  private computeState(): SpacetimeClientState {
    const conn = this.conn;
    let matches: DiscoverableLobby[] = [];
    let myMatches: Match[] = [];
    let lobbyRoster: LobbySeat[] = [];
    let myShips: Ship[] = [];
    let myStructures: Structure[] = [];
    let myMemberships: MatchMember[] = [];
    let myFactionStates: FactionState[] = [];
    let visibleEnemies: DetectedEnemyContact[] = [];
    let worldChunks: GeminiKnownChunk[] = [];
    let salvageNodes: GeminiKnownSalvage[] = [];
    let battleShips: GeminiBattleShip[] = [];
    let battleStructures: GeminiBattleStructure[] = [];
    let materialDeposits: KnownMaterialDeposit[] = [];
    let materialBalances: OwnedMaterialBalance[] = [];
    let shipRefits: OwnedShipRefit[] = [];
    let productionJobs: OwnedProductionJob[] = [];
    let attackOrders: OwnedAttackOrder[] = [];
    let battleProjectiles: BattleProjectile[] = [];
    let battleImpacts: AuthoritativeCombatImpact[] = [];
    let finalStandings: CompletedFactionStanding[] = [];

    if (conn && this.status === "connected") {
      try {
        matches = Array.from(conn.db.publicLobbies.iter());
        myMatches = Array.from(conn.db.myMatches.iter());
        lobbyRoster = Array.from(conn.db.myLobbyRoster.iter());
        myShips = Array.from(conn.db.myShips.iter());
        myStructures = Array.from(conn.db.myStructures.iter());
        myMemberships = Array.from(conn.db.myMemberships.iter());
        myFactionStates = Array.from(conn.db.myFactionStates.iter());
        visibleEnemies = Array.from(conn.db.myVisibleEnemies.iter());
        worldChunks = Array.from(conn.db.myGeminiWorldChunks.iter());
        salvageNodes = Array.from(conn.db.myGeminiSalvage.iter());
        battleShips = Array.from(conn.db.myGeminiShips.iter());
        battleStructures = Array.from(conn.db.myGeminiStructures.iter());
        materialDeposits = Array.from(conn.db.myMaterialDeposits.iter());
        materialBalances = Array.from(conn.db.myMaterialBalances.iter());
        shipRefits = Array.from(conn.db.myShipRefits.iter());
        productionJobs = Array.from(conn.db.myProductionJobs.iter());
        attackOrders = Array.from(conn.db.myAttackOrders.iter());
        battleProjectiles = Array.from(conn.db.myBattleProjectiles.iter());
        battleImpacts = Array.from(conn.db.myBattleImpacts.iter());
        finalStandings = Array.from(conn.db.myCompletedStandings.iter());
      } catch {
        // Cache during transition
      }
    }

    // Determine active match ID deterministically
    let activeMatchId = this.activeMatchId;
    if (activeMatchId === null && myMemberships.length > 0) {
      // Sort memberships by matchId ascending to deterministically pick the latest match
      const sorted = [...myMemberships].sort((a, b) =>
        a.matchId > b.matchId ? 1 : a.matchId < b.matchId ? -1 : 0
      );
      activeMatchId = sorted[sorted.length - 1]!.matchId;
    }

    const activeMatch =
      activeMatchId !== null
        ? myMatches.find((m) => m.id === activeMatchId) || null
        : null;

    const myMembership =
      activeMatchId !== null
        ? myMemberships.find((m) => m.matchId === activeMatchId) || null
        : null;

    const myFaction =
      activeMatchId !== null && myMembership !== null
        ? myFactionStates.find(
            (f) =>
              f.matchId === activeMatchId && f.slot === myMembership.slot
          ) || null
        : null;

    const filteredShips =
      activeMatchId !== null
        ? myShips.filter((s) => s.matchId === activeMatchId)
        : [];

    const filteredStructures =
      activeMatchId !== null
        ? myStructures.filter((s) => s.matchId === activeMatchId)
        : [];

    const filteredEnemies =
      activeMatchId !== null
        ? visibleEnemies.filter((e) => e.matchId === activeMatchId)
        : [];

    return {
      status: this.status,
      subscriptionStatus: this.subscriptionStatus,
      identity: this.identity,
      error: this.error,
      matches,
      myMatches,
      lobbyRoster: activeMatchId === null ? [] : lobbyRoster.filter(row=>row.matchId===activeMatchId),
      activeMatchId,
      activeMatch,
      myMembership,
      myFaction,
      myShips: filteredShips,
      myStructures: filteredStructures,
      visibleEnemies: filteredEnemies,
      worldChunks: activeMatchId === null ? [] : worldChunks.filter(row => row.matchId === activeMatchId),
      salvageNodes: activeMatchId === null ? [] : salvageNodes.filter(row => row.matchId === activeMatchId),
      battleShips: activeMatchId === null ? [] : battleShips.filter(row => row.matchId === activeMatchId),
      battleStructures: activeMatchId === null ? [] : battleStructures.filter(row => row.matchId === activeMatchId),
      materialDeposits: activeMatchId === null ? [] : materialDeposits.filter(row => row.matchId === activeMatchId),
      materialBalances: activeMatchId === null ? [] : materialBalances.filter(row => row.matchId === activeMatchId),
      shipRefits: activeMatchId === null ? [] : shipRefits.filter(row => row.matchId === activeMatchId),
      productionJobs: activeMatchId === null ? [] : productionJobs.filter(row => row.matchId === activeMatchId),
      attackOrders: activeMatchId === null ? [] : attackOrders.filter(row => row.matchId === activeMatchId),
      battleProjectiles: activeMatchId === null ? [] : battleProjectiles.filter(row => row.matchId === activeMatchId),
      battleImpacts: activeMatchId === null ? [] : battleImpacts.filter(row => row.matchId === activeMatchId),
      finalStandings: activeMatchId === null ? [] : finalStandings.filter(row => row.matchId === activeMatchId),
    };
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  subscribeEntities(listener: EntityListener): () => void {
    this.entityListeners.add(listener);
    return () => {
      this.entityListeners.delete(listener);
    };
  }

  private notify(): void {
    this.cachedState = this.computeState();
    for (const listener of this.listeners) {
      try {
        listener(this.cachedState);
      } catch (err) {
        console.error("Error in state listener:", err);
      }
    }
    for (const el of this.entityListeners) {
      try {
        el();
      } catch (err) {
        console.error("Error in entity listener:", err);
      }
    }
  }

  setActiveMatchId(id: bigint | null): void {
    this.activeMatchId = id;
    this.notify();
  }

  selectMatch(id: bigint | null): void {
    this.setActiveMatchId(id);
  }

  connect(): void {
    if (this.disconnectTimer) {
      clearTimeout(this.disconnectTimer);
      this.disconnectTimer = null;
    }

    // Guard: do not create duplicate connections if currently connected, connecting, or reconnecting
    if (
      this.conn &&
      (this.status === "connected" ||
        this.status === "connecting" ||
        this.status === "reconnecting")
    ) {
      return;
    }

    // Clean up any stale connection instance before creating a new one
    if (this.conn) {
      try {
        this.conn.disconnect();
      } catch {
        // ignore
      }
      this.conn = null;
    }

    const generation = ++this.connectionGeneration;
    this.status = "connecting";
    this.subscriptionStatus = "inactive";
    this.error = null;
    this.tableCallbacksBoundConnection = null;
    this.notify();

    const token = this.getStoredToken() || undefined;

    try {
      this.conn = DbConnection.builder()
        .withUri(this.host)
        .withDatabaseName(this.database)
        .withToken(token)
        .withAutomaticReconnect()
        .onConnect((connection, identity, authToken) => {
          if (generation !== this.connectionGeneration) return;
          this.status = "connected";
          this.identity = identity.toHexString();
          this.setStoredToken(authToken);
          this.error = null;

          if (this.tableCallbacksBoundConnection !== connection) {
            this.attachTableCallbacks(connection);
            this.tableCallbacksBoundConnection = connection;
          }

          this.applySubscriptions(connection, generation);
          this.notify();
        })
        .onAutomaticReconnect((connection, identity, authToken) => {
          if (generation !== this.connectionGeneration) return;
          this.status = "connected";
          this.identity = identity.toHexString();
          this.setStoredToken(authToken);
          this.error = null;

          if (this.tableCallbacksBoundConnection !== connection) {
            this.attachTableCallbacks(connection);
            this.tableCallbacksBoundConnection = connection;
          }

          this.notify();
        })
        .onConnectError((_ctx, err, nextAttempt, _nextDelay) => {
          if (generation !== this.connectionGeneration) return;
          this.error = err.message || "Failed to connect to SpacetimeDB";
          this.status = nextAttempt !== undefined ? "reconnecting" : "error";
          this.subscriptionStatus = "inactive";
          this.notify();
        })
        .onDisconnect((_ctx, err, nextAttempt, _nextDelay) => {
          if (generation !== this.connectionGeneration) return;
          if (err) {
            this.error = err.message;
          }
          this.status =
            nextAttempt !== undefined ? "reconnecting" : "disconnected";
          if (this.status === "disconnected") {
            this.subscriptionStatus = "inactive";
          }
          this.notify();
        })
        .build();
    } catch (err: any) {
      if (generation !== this.connectionGeneration) return;
      this.status = "error";
      this.subscriptionStatus = "inactive";
      this.error =
        err?.message || "Failed to initialize SpacetimeDB connection";
      this.notify();
    }
  }

  private attachTableCallbacks(conn: DbConnection): void {
    const notifyChange = () => this.notify();

    // Table update listeners
    conn.db.publicLobbies.onInsert(notifyChange);
    conn.db.publicLobbies.onUpdate(notifyChange);
    conn.db.publicLobbies.onDelete(notifyChange);
    conn.db.myMatches.onInsert(notifyChange);
    conn.db.myMatches.onUpdate(notifyChange);
    conn.db.myMatches.onDelete(notifyChange);
    conn.db.myLobbyRoster.onInsert(notifyChange);
    conn.db.myLobbyRoster.onUpdate(notifyChange);
    conn.db.myLobbyRoster.onDelete(notifyChange);

    conn.db.myMemberships.onInsert((_ctx, row) => {
      if (this.pendingCreateMatch) {
        this.activeMatchId = row.matchId;
        this.pendingCreateMatch = false;
      }
      this.notify();
    });
    conn.db.myMemberships.onUpdate(notifyChange);
    conn.db.myMemberships.onDelete(notifyChange);

    conn.db.myFactionStates.onInsert(notifyChange);
    conn.db.myFactionStates.onUpdate(notifyChange);
    conn.db.myFactionStates.onDelete(notifyChange);

    conn.db.myShips.onInsert(notifyChange);
    conn.db.myShips.onUpdate(notifyChange);
    conn.db.myShips.onDelete(notifyChange);

    conn.db.myStructures.onInsert(notifyChange);
    conn.db.myStructures.onUpdate(notifyChange);
    conn.db.myStructures.onDelete(notifyChange);

    conn.db.myVisibleEnemies.onInsert(notifyChange);
    conn.db.myVisibleEnemies.onUpdate(notifyChange);
    conn.db.myVisibleEnemies.onDelete(notifyChange);

    for (const table of [conn.db.myGeminiWorldChunks, conn.db.myGeminiSalvage,
      conn.db.myGeminiShips, conn.db.myGeminiStructures,
      conn.db.myMaterialDeposits, conn.db.myMaterialBalances,
      conn.db.myShipRefits, conn.db.myProductionJobs,
      conn.db.myAttackOrders, conn.db.myBattleProjectiles, conn.db.myBattleImpacts,
      conn.db.myCompletedStandings]) {
      table.onInsert(notifyChange);
      table.onUpdate(notifyChange);
      table.onDelete(notifyChange);
    }
  }

  private applySubscriptions(conn: DbConnection, generation: number): void {
    if (this.subHandle) {
      try {
        this.subHandle.unsubscribe();
      } catch {
        // ignore
      }
      this.subHandle = null;
    }

    this.subscriptionStatus = "subscribing";

    this.subHandle = conn
      .subscriptionBuilder()
      .onApplied(() => {
        if (generation !== this.connectionGeneration) return;
        this.subscriptionStatus = "applied";
        this.error = null;
        this.notify();
      })
      .onError((ctx) => {
        if (generation !== this.connectionGeneration) return;
        this.subscriptionStatus = "error";
        this.error = extractSubscriptionErrorMessage(ctx);
        console.error("Subscription error:", this.error, ctx);
        this.notify();
      })
      .subscribe([
        "SELECT * FROM public_lobbies",
        "SELECT * FROM my_matches",
        "SELECT * FROM my_lobby_roster",
        "SELECT * FROM my_memberships",
        "SELECT * FROM my_ships",
        "SELECT * FROM my_structures",
        "SELECT * FROM my_faction_states",
        "SELECT * FROM my_visible_enemies",
        "SELECT * FROM my_gemini_world_chunks",
        "SELECT * FROM my_gemini_salvage",
        "SELECT * FROM my_gemini_ships",
        "SELECT * FROM my_gemini_structures",
        "SELECT * FROM my_material_deposits",
        "SELECT * FROM my_material_balances",
        "SELECT * FROM my_ship_refits",
        "SELECT * FROM my_production_jobs",
        "SELECT * FROM my_attack_orders",
        "SELECT * FROM my_battle_projectiles",
        "SELECT * FROM my_battle_impacts",
        "SELECT * FROM my_completed_standings",
      ]);
  }

  resubscribe(): void {
    if (this.conn && this.status === "connected") {
      this.error = null;
      this.applySubscriptions(this.conn, this.connectionGeneration);
      this.notify();
    }
  }

  acquire(): () => void {
    this.refCount++;
    if (this.disconnectTimer) {
      clearTimeout(this.disconnectTimer);
      this.disconnectTimer = null;
    }
    if (!this.conn || this.status === "disconnected") {
      this.connect();
    }
    return () => {
      this.refCount--;
      if (this.refCount <= 0) {
        this.refCount = 0;
        // Delay disconnect slightly to handle React StrictMode unmount/mount cycle safely
        this.disconnectTimer = setTimeout(() => {
          if (this.refCount === 0) {
            this.disconnect();
          }
        }, 300);
      }
    };
  }

  disconnect(): void {
    this.connectionGeneration++;
    if (this.subHandle) {
      try {
        this.subHandle.unsubscribe();
      } catch {
        // ignore
      }
      this.subHandle = null;
    }
    if (this.conn) {
      try {
        this.conn.disconnect();
      } catch {
        // ignore
      }
      this.conn = null;
    }
    this.tableCallbacksBoundConnection = null;
    this.pendingCreateMatch = false;
    this.status = "disconnected";
    this.subscriptionStatus = "inactive";
    this.notify();
  }

  resetIdentity(): void {
    this.disconnect();
    this.clearStoredToken();
    this.identity = null;
    this.activeMatchId = null;
    this.connect();
  }

  // Authoritative Reducer Actions
  async createMatch(maxSlots: number = MATCH_CAPACITY.minSlots): Promise<void> {
    if (!validMatchCapacity(maxSlots)) throw new Error(`Matches support ${MATCH_CAPACITY.minSlots}–${MATCH_CAPACITY.publicMaxSlots} total factions`);
    if (!this.conn || this.status !== "connected") {
      throw new Error("Cannot create match: not connected to SpacetimeDB");
    }
    const prevMembershipMatchIds = new Set(
      Array.from(this.conn.db.myMemberships.iter()).map((m) => m.matchId)
    );
    this.pendingCreateMatch = true;
    try {
      await this.conn.reducers.createMatch({ maxSlots });
      // If the subscription update already arrived during the await:
      const newMembership = Array.from(this.conn.db.myMemberships.iter()).find(
        (m) => !prevMembershipMatchIds.has(m.matchId)
      );
      if (newMembership) {
        this.activeMatchId = newMembership.matchId;
        this.pendingCreateMatch = false;
        this.notify();
      }
    } catch (err) {
      this.pendingCreateMatch = false;
      throw err;
    }
  }

  /**
   * A real single-human skirmish: create a new server-owned match, provision a
   * server-owned bot seat, then start it. Never impersonate a second client.
   * Phase changes and membership arrive through authorized subscriptions.
   */
  async quickPlay(difficulty:BotDifficulty=DEFAULT_AI_DIFFICULTY): Promise<bigint> {
    if(!isBotDifficulty(difficulty))throw new Error("Invalid bot difficulty");
    if (this.quickPlayPending) {
      throw new Error("Quick Play is already starting");
    }
    const conn = this.conn;
    if (!conn || this.status !== "connected" || this.subscriptionStatus !== "applied") {
      throw new Error("Quick Play requires an active SpacetimeDB subscription");
    }
    const generation = this.connectionGeneration;
    const previousMatchIds = new Set(
      Array.from(conn.db.myMemberships.iter()).map((row) => row.matchId)
    );
    this.quickPlayPending = true;
    try {
      await this.createMatch(2);
      const matchId = await new Promise<bigint>((resolve, reject) => {
        let settled = false;
        let unsubscribe: () => void = () => {};
        const finish = (id: bigint | null, reason?: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timeout);
          unsubscribe();
          if (id !== null) resolve(id);
          else reject(reason || new Error("Could not identify the new Quick Play match"));
        };
        const timeout = setTimeout(
          () => finish(null, new Error("Timed out waiting for the new match membership")),
          10000
        );
        const check = () => {
          if (this.connectionGeneration !== generation || this.conn !== conn ||
              this.status !== "connected") {
            finish(null, new Error("Connection changed during Quick Play"));
            return;
          }
          const membership = Array.from(conn.db.myMemberships.iter())
            .find((row) => !previousMatchIds.has(row.matchId));
          if (membership) finish(membership.matchId);
        };
        // subscribe() invokes the listener synchronously; handle immediate resolution.
        unsubscribe = this.subscribe(check);
        if (settled) unsubscribe();
      });

      if (this.connectionGeneration !== generation || this.conn !== conn ||
          this.status !== "connected") {
        throw new Error("Connection changed during Quick Play");
      }
      await conn.reducers.addBot({ matchId, difficulty });
      await conn.reducers.startMatch({ matchId });
      if(this.identity&&this.connectionGeneration===generation&&this.conn===conn){
        try{rememberSkirmish(localStorage,skirmishPreferenceKey(this.host,this.database,this.identity),matchId,difficulty)}catch{/* no browser storage */}
      }
      this.setActiveMatchId(matchId);
      return matchId;
    } finally {
      this.quickPlayPending = false;
    }
  }

  getRematchDifficulty(matchId:bigint):BotDifficulty{
    if(!this.identity)return DEFAULT_AI_DIFFICULTY;
    try{return rematchDifficulty(localStorage,skirmishPreferenceKey(this.host,this.database,this.identity),matchId)}catch{return DEFAULT_AI_DIFFICULTY}
  }

  async addLobbyBot(matchId:bigint,difficulty:BotDifficulty):Promise<void>{
    if(!this.conn||this.status!=="connected"||this.subscriptionStatus!=="applied")throw new Error("Not connected");
    if(!isBotDifficulty(difficulty))throw new Error("Invalid bot difficulty");
    await this.conn.reducers.addBot({matchId,difficulty});
  }
  async removeLobbyBot(matchId:bigint,slot:number):Promise<void>{
    if(!this.conn||this.status!=="connected"||this.subscriptionStatus!=="applied")throw new Error("Not connected");
    await this.conn.reducers.removeBot({matchId,slot});
  }

  /** Gemini gameplay actions, all authorized and validated by SpacetimeDB. */
  async placeStructure(kind: string, gridX: number, gridY: number): Promise<void> {
    const matchId = this.getState().activeMatchId;
    if (!this.conn || this.status !== "connected" || matchId === null)
      throw new Error("No connected match for construction");
    await this.conn.reducers.placeStructure({ matchId, kind, gridX, gridY });
  }

  /** Single atomic transaction for an entire validated build rectangle. */
  async placeStructuresBox(
    kind: string,
    startX: number, startY: number,
    endX: number, endY: number,
  ): Promise<void> {
    const matchId = this.getState().activeMatchId;
    if (!this.conn || this.status !== "connected" || matchId === null)
      throw new Error("No connected match for box construction");
    await this.conn.reducers.placeStructuresBox({
      matchId, kind, startX, startY, endX, endY,
    });
  }

  async orderHarvest(shipId: bigint, nodeId: bigint): Promise<void> {
    if (!this.conn || this.status !== "connected")
      throw new Error("Not connected for salvage harvesting");
    await this.conn.reducers.orderHarvest({ shipId, nodeId });
  }

  async orderMaterialHarvest(shipId: bigint, nodeId: bigint): Promise<void> {
    if (!this.conn || this.status !== "connected")
      throw new Error("Not connected for material collection");
    await this.conn.reducers.orderMaterialHarvest({ shipId, nodeId });
  }

  async refitShip(
    workshopId: bigint,
    shipId: bigint,
    kind: "reinforced_hull" | "high_output_engine",
  ): Promise<void> {
    if (!this.conn || this.status !== "connected")
      throw new Error("Not connected for Workshop refit");
    await this.conn.reducers.refitShip({ workshopId, shipId, kind });
  }

  async enqueueShip(shipyardId: bigint, kind: string): Promise<void> {
    if (!this.conn || this.status !== "connected")
      throw new Error("Not connected for ship production");
    await this.conn.reducers.enqueueShip({ shipyardId, kind });
  }

  async repairShip(workshopId: bigint, shipId: bigint, requestedHp: number): Promise<void> {
    if (!this.conn || this.status !== "connected")
      throw new Error("Not connected for Workshop repairs");
    await this.conn.reducers.repairShip({ workshopId, shipId, requestedHp });
  }

  async repairStructure(workshopId: bigint, structureId: bigint, requestedHp: number): Promise<void> {
    if (!this.conn || this.status !== "connected")
      throw new Error("Not connected for Workshop repairs");
    await this.conn.reducers.repairStructure({ workshopId, structureId, requestedHp });
  }

  async upgradeWorkshop(workshopId: bigint): Promise<void> {
    if (!this.conn || this.status !== "connected")
      throw new Error("Not connected for Workshop upgrade");
    await this.conn.reducers.upgradeWorkshop({ workshopId });
  }

  async cancelShipProduction(orderId: bigint): Promise<void> {
    if (!this.conn || this.status !== "connected")
      throw new Error("Not connected for shipyard production");
    await this.conn.reducers.cancelShipProduction({ orderId });
  }

  async stopShip(shipId: bigint): Promise<void> {
    if (!this.conn || this.status !== "connected")
      throw new Error("Not connected for ship controls");
    await this.conn.reducers.stopShip({ shipId });
  }

  async aimWeapon(sourceId: bigint, targetX: number, targetY: number): Promise<void> {
    const ownShip = this.getState().myShips.find(ship => ship.id === sourceId);
    if (!this.conn || this.status !== "connected" || !ownShip)
      throw new Error("Select an owned ship to aim");
    const desiredAngleDeg = Math.atan2(targetY - ownShip.y, targetX - ownShip.x) * 180 / Math.PI;
    await this.conn.reducers.aimWeapon({
      sourceType: "ship", sourceId, desiredAngleDeg,
    });
  }

  async fireWeapon(sourceId: bigint, targetType: "ship" | "structure", targetId: bigint): Promise<void> {
    if (!this.conn || this.status !== "connected")
      throw new Error("Not connected for combat");
    await this.conn.reducers.fireWeapon({
      sourceType: "ship", sourceId, targetType, targetId,
    });
  }

  async joinMatch(matchId: bigint): Promise<void> {
    if (!this.conn || this.status !== "connected") {
      throw new Error("Cannot join match: not connected to SpacetimeDB");
    }
    const isAlreadyMember = Array.from(this.conn.db.myMemberships.iter()).some(
      (m) => m.matchId === matchId
    );
    if (!isAlreadyMember) {
      await this.conn.reducers.joinMatch({ matchId });
    }
    this.activeMatchId = matchId;
    this.notify();
  }

  async cancelLobby(matchId: bigint): Promise<void> {
    if (!this.conn || this.status !== "connected") {
      throw new Error("Cannot cancel lobby: not connected to SpacetimeDB");
    }
    await this.conn.reducers.cancelLobby({ matchId });
  }

  async startMatch(matchId: bigint): Promise<void> {
    if (!this.conn || this.status !== "connected") {
      throw new Error("Cannot start match: not connected to SpacetimeDB");
    }
    await this.conn.reducers.startMatch({ matchId });
  }

  async issueShipOrder(
    shipId: bigint,
    targetX: number,
    targetY: number
  ): Promise<void> {
    if (!this.conn || this.status !== "connected") {
      throw new Error("Cannot order ship: not connected to SpacetimeDB");
    }
    await this.conn.reducers.issueShipOrder({
      shipId,
      targetX,
      targetY,
    });
  }

  /**
   * Persistent, server-authoritative attack order. The server owns approach,
   * turret aiming, cooldown and impact; the client only names the target once.
   */
  async issueAttackOrder(
    shipId: bigint,
    targetType: "ship" | "structure",
    targetId: bigint,
  ): Promise<void> {
    if (!this.conn || this.status !== "connected")
      throw new Error("Not connected for naval combat");
    await this.conn.reducers.issueAttackOrder({ shipId, targetType, targetId });
  }

  getConnection(): DbConnection | null {
    return this.conn;
  }
}

export const spacetimeClient = new SpacetimeClient();
if (typeof window !== "undefined" && import.meta.env.DEV) {
  (window as any).__spacetimeClient = spacetimeClient;
}
