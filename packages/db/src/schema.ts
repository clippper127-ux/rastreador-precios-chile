import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  date,
  smallint,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/*
 * Convenciones:
 * - Precios en enteros CLP (`integer`, sin decimales).
 * - Fechas en `timestamptz`.
 * - RLS, FKs hacia auth.users y triggers están en la migración SQL custom `0001_rls_auth.sql`.
 */

const ts = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => ts("created_at").notNull().defaultNow();

// ─── Enums ────────────────────────────────────────────────────────────────────

export const priceSourceEnum = pgEnum("price_source", [
  "api",
  "feed",
  "pricto",
  "server",
  "ai",
  "extension",
  "manual",
]);
export const stockStatusEnum = pgEnum("stock_status", [
  "in_stock",
  "preorder",
  "out_of_stock",
  "discontinued",
  "unknown",
]);
export const sellerTypeEnum = pgEnum("seller_type", ["official", "store", "third_party"]);
export const storeStatusEnum = pgEnum("store_status", ["ok", "degraded", "blocked"]);
export const searchModeEnum = pgEnum("search_mode", ["server", "link"]);
export const strategyKindEnum = pgEnum("strategy_kind", [
  "schema_org",
  "next_data",
  "css",
  "xpath",
  "regex",
  "jsonpath",
]);
export const strategyStatusEnum = pgEnum("strategy_status", ["proposed", "approved", "disabled"]);
export const strategyOriginEnum = pgEnum("strategy_origin", ["builtin", "human", "ai"]);
export const listingStatusEnum = pgEnum("listing_status", ["active", "archived"]);
export const priceBasisEnum = pgEnum("price_basis", ["no_card", "with_card", "both"]);
export const alertKindEnum = pgEnum("alert_kind", ["target", "drop_pct", "all_time_low", "restock"]);
/** "paused": no se envió porque el usuario tenía las alertas en pausa (queda en el historial). */
export const alertStatusEnum = pgEnum("alert_status", ["pending", "sent", "failed", "paused"]);
export const runnerEnum = pgEnum("runner", ["gha", "local"]);

// ─── Usuarios ────────────────────────────────────────────────────────────────

/** 1:1 con auth.users (FK y trigger de creación en la migración SQL). */
export const profiles = pgTable("profiles", {
  id: uuid("id").primaryKey(),
  displayName: text("display_name"),
  comuna: text("comuna"),
  timezone: text("timezone").notNull().default("America/Santiago"),
  telegramChatId: bigint("telegram_chat_id", { mode: "number" }),
  /** Código de un solo uso para vincular Telegram (/start <código>), con vencimiento. */
  telegramLinkCode: text("telegram_link_code"),
  telegramLinkExpiresAt: ts("telegram_link_expires_at"),
  /** Radar de ofertas: palabras a vigilar en canales/grupos y si avisar "errores de precio". */
  radarKeywords: text("radar_keywords").array().notNull().default(sql`'{}'::text[]`),
  radarPriceErrors: boolean("radar_price_errors").notNull().default(true),
  /** Ofertas destacadas: 0 apagado, 1 pocas, 2 normal, 3 muchas. */
  radarHotLevel: smallint("radar_hot_level").notNull().default(2),
  /** Palabras extra que suman puntaje a una oferta ("tiradísimo", "a luca"...). */
  radarHotWords: text("radar_hot_words").array().notNull().default(sql`'{}'::text[]`),
  /** Filtros para destacadas y errores de precio: solo estas categorías (vacío = todas), nunca estas, palabras bloqueadas. */
  radarCatsInclude: text("radar_cats_include").array().notNull().default(sql`'{}'::text[]`),
  radarCatsExclude: text("radar_cats_exclude").array().notNull().default(sql`'{}'::text[]`),
  radarBlockWords: text("radar_block_words").array().notNull().default(sql`'{}'::text[]`),
  /** Categorías que pasan aunque traigan una palabra bloqueada ("/desbloquear perfumes"). */
  radarCatsAlways: text("radar_cats_always").array().notNull().default(sql`'{}'::text[]`),
  emailAlerts: boolean("email_alerts").notNull().default(true),
  weeklyDigest: boolean("weekly_digest").notNull().default(false),
  /** Pausas (Ajustes): no enviar avisos, no leer el radar para este usuario, no usar la IA (Gemini). */
  pauseAlerts: boolean("pause_alerts").notNull().default(false),
  pauseRadar: boolean("pause_radar").notNull().default(false),
  pauseAi: boolean("pause_ai").notNull().default(false),
  /** Búsqueda diaria de cupones en una de las tiendas que sigue. */
  autoCoupons: boolean("auto_coupons").notNull().default(true),
  /** Bancos de los que quiere aviso cuando aparece un BIN nuevo ("*" = todos, vacío = sin avisos) y hasta cuál ya se avisó. */
  binBanks: text("bin_banks").array().notNull().default(sql`'{}'::text[]`),
  binAlertLastId: bigint("bin_alert_last_id", { mode: "number" }).notNull().default(0),
  /** Aviso cuando un canal publica un cupón que sirve para algo que sigue, y hasta cuál ya se revisó. */
  couponAlerts: boolean("coupon_alerts").notNull().default(true),
  couponAlertLastId: bigint("coupon_alert_last_id", { mode: "number" }).notNull().default(0),
  /** Avisar siempre las ofertas que alguien reenvía desde un canal o grupo privado. */
  forwardAlerts: boolean("forward_alerts").notNull().default(true),
  /** Pregunta del bot en espera de respuesta: "target:<productId>:<ms>" (ver telegram.ts). */
  botPending: text("bot_pending"),
  /** Hash SHA-256 del token de la extensión; el token en claro solo se muestra una vez. */
  extensionTokenHash: text("extension_token_hash"),
  isAdmin: boolean("is_admin").notNull().default(false),
  createdAt: createdAt(),
});

// ─── Tiendas ─────────────────────────────────────────────────────────────────

/** Configuración (store_config) y salud (store_health) de cada tienda. */
export const stores = pgTable("stores", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  domain: text("domain").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  /** Fuentes en orden de preferencia; se usa la primera que funcione. */
  sourceChain: priceSourceEnum("source_chain").array().notNull(),
  searchMode: searchModeEnum("search_mode").notNull().default("link"),
  searchUrlTemplate: text("search_url_template"),
  minCheckIntervalMin: integer("min_check_interval_min").notNull().default(360),
  maxRequestsPerMin: integer("max_requests_per_min").notNull().default(10),
  paused: boolean("paused").notNull().default(false),
  status: storeStatusEnum("status").notNull().default("ok"),
  backoffLevel: integer("backoff_level").notNull().default(0),
  blockedUntil: ts("blocked_until"),
  lastSuccessAt: ts("last_success_at"),
  lastErrorAt: ts("last_error_at"),
  lastError: text("last_error"),
  notes: text("notes"),
});

/** Rate limit global por tienda, compartido entre runners (Actions + PC). */
export const storeRate = pgTable("store_rate", {
  storeId: text("store_id")
    .primaryKey()
    .references(() => stores.id, { onDelete: "cascade" }),
  nextAllowedAt: ts("next_allowed_at").notNull().defaultNow(),
});

export const extractionStrategies = pgTable(
  "extraction_strategies",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    storeId: text("store_id")
      .notNull()
      .references(() => stores.id, { onDelete: "cascade" }),
    kind: strategyKindEnum("kind").notNull(),
    /** Selectores / rutas por campo: { title, priceNormal, priceOffer, priceCard, stock, ... }. */
    config: jsonb("config").notNull(),
    priority: integer("priority").notNull().default(100),
    status: strategyStatusEnum("status").notNull().default("proposed"),
    origin: strategyOriginEnum("origin").notNull().default("human"),
    createdAt: createdAt(),
    approvedAt: ts("approved_at"),
  },
  (t) => [index("extraction_strategies_store_idx").on(t.storeId, t.status, t.priority)],
);

export const fetchRuns = pgTable("fetch_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  runner: runnerEnum("runner").notNull(),
  startedAt: ts("started_at").notNull().defaultNow(),
  finishedAt: ts("finished_at"),
  listingsChecked: integer("listings_checked").notNull().default(0),
  snapshotsInserted: integer("snapshots_inserted").notNull().default(0),
  errors: integer("errors").notNull().default(0),
  summary: jsonb("summary"),
});

/** Límite de requests por ventana (p. ej. la API de la extensión), sin Redis. */
export const rateLimits = pgTable(
  "rate_limits",
  {
    key: text("key").notNull(),
    windowStart: ts("window_start").notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] })],
);

// ─── Catálogo (compartido entre usuarios) ────────────────────────────────────

export const products = pgTable(
  "products",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    canonicalName: text("canonical_name").notNull(),
    brand: text("brand"),
    model: text("model"),
    /** Capacidad, color, talla... */
    variant: jsonb("variant"),
    ean: text("ean"),
    category: text("category"),
    imageUrl: text("image_url"),
    unitQty: numeric("unit_qty"),
    unit: text("unit"),
    /** Última vez que se buscó su historial en otras fuentes (product-history.ts). */
    historyTriedAt: ts("history_tried_at"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("products_ean_uq").on(t.ean).where(sql`${t.ean} is not null`)],
);

export const listings = pgTable(
  "listings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    storeId: text("store_id")
      .notNull()
      .references(() => stores.id),
    /** Normalizada con `normalizeListingUrl`. */
    url: text("url").notNull(),
    externalId: text("external_id"),
    /** Publicación equivalente en SoloTodo (precio vía su API pública). */
    solotodoEntityId: bigint("solotodo_entity_id", { mode: "number" }),
    /** Último intento de encontrarla en SoloTodo (para no buscar en cada pasada). */
    solotodoCheckedAt: ts("solotodo_checked_at"),
    /** Cuándo se importó el historial de precios desde SoloTodo (una sola vez). */
    solotodoHistoryAt: ts("solotodo_history_at"),
    ean: text("ean"),
    title: text("title").notNull(),
    imageUrl: text("image_url"),
    seller: text("seller"),
    sellerType: sellerTypeEnum("seller_type"),
    sellerReputation: text("seller_reputation"),

    // Estado actual (desnormalizado para el dashboard).
    priceNormal: integer("price_normal"),
    priceOffer: integer("price_offer"),
    priceCard: integer("price_card"),
    cardName: text("card_name"),
    stockStatus: stockStatusEnum("stock_status").notNull().default("unknown"),
    shippingInfo: text("shipping_info"),
    lastSource: priceSourceEnum("last_source"),
    lastChangedAt: ts("last_changed_at"),
    lastCheckedAt: ts("last_checked_at"),

    // Cola de trabajo (sin Redis).
    nextCheckAt: ts("next_check_at").notNull().defaultNow(),
    attempts: integer("attempts").notNull().default(0),
    lockedUntil: ts("locked_until"),
    lastError: text("last_error"),

    status: listingStatusEnum("status").notNull().default("active"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("listings_url_uq").on(t.url),
    index("listings_product_idx").on(t.productId),
    index("listings_queue_idx").on(t.nextCheckAt).where(sql`${t.status} = 'active'`),
  ],
);

/**
 * Precios pasados del mismo producto en OTRAS fuentes: tiendas que la persona no sigue (SoloTodo) o el más bajo
 * registrado (Apify). Solo de referencia: se muestran en el gráfico, no disparan alertas.
 */
export const priceRefs = pgTable(
  "price_refs",
  {
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    source: text("source").$type<"solotodo" | "registro">().notNull(),
    /** Nombre de la tienda. */
    store: text("store").notNull(),
    day: date("day").notNull(),
    price: integer("price").notNull(),
  },
  (t) => [primaryKey({ columns: [t.productId, t.source, t.store, t.day] })],
);

/** Historial: solo se inserta cuando cambia el precio o el stock. */
export const priceSnapshots = pgTable(
  "price_snapshots",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    listingId: uuid("listing_id")
      .notNull()
      .references(() => listings.id, { onDelete: "cascade" }),
    observedAt: ts("observed_at").notNull().defaultNow(),
    priceNormal: integer("price_normal"),
    priceOffer: integer("price_offer"),
    priceCard: integer("price_card"),
    cardName: text("card_name"),
    stockStatus: stockStatusEnum("stock_status").notNull(),
    source: priceSourceEnum("source").notNull(),
    /** Usuario que lo reportó (extensión o ingreso manual). */
    reportedBy: uuid("reported_by"),
  },
  (t) => [index("price_snapshots_listing_time_idx").on(t.listingId, t.observedAt.desc())],
);

// ─── Lo personal ─────────────────────────────────────────────────────────────

export const watches = pgTable(
  "watches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    targetPrice: integer("target_price"),
    dropPct: numeric("drop_pct"),
    notifyAllTimeLow: boolean("notify_all_time_low").notNull().default(true),
    notifyRestock: boolean("notify_restock").notNull().default(true),
    priceBasis: priceBasisEnum("price_basis").notNull().default("no_card"),
    excludeThirdParty: boolean("exclude_third_party").notNull().default(false),
    channels: text("channels").array().notNull().default(sql`'{telegram}'::text[]`),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("watches_user_product_uq").on(t.userId, t.productId)],
);

/** Qué tiendas sigue el usuario para ese producto. */
export const watchListings = pgTable(
  "watch_listings",
  {
    watchId: uuid("watch_id")
      .notNull()
      .references(() => watches.id, { onDelete: "cascade" }),
    listingId: uuid("listing_id")
      .notNull()
      .references(() => listings.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(true),
    /** Para no repetir "bajo el objetivo": se rearma cuando el precio vuelve a subir. */
    targetArmed: boolean("target_armed").notNull().default(true),
  },
  (t) => [primaryKey({ columns: [t.watchId, t.listingId] }), index("watch_listings_listing_idx").on(t.listingId)],
);

export const alerts = pgTable(
  "alerts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull(),
    watchId: uuid("watch_id")
      .notNull()
      .references(() => watches.id, { onDelete: "cascade" }),
    listingId: uuid("listing_id")
      .notNull()
      .references(() => listings.id, { onDelete: "cascade" }),
    snapshotId: bigint("snapshot_id", { mode: "number" }).references(() => priceSnapshots.id, {
      onDelete: "set null",
    }),
    kind: alertKindEnum("kind").notNull(),
    /** Único: evita avisar dos veces por el mismo evento. */
    dedupeKey: text("dedupe_key").notNull(),
    channel: text("channel").notNull(),
    status: alertStatusEnum("status").notNull().default("pending"),
    payload: jsonb("payload"),
    createdAt: createdAt(),
    sentAt: ts("sent_at"),
  },
  (t) => [
    uniqueIndex("alerts_dedupe_uq").on(t.dedupeKey, t.channel),
    index("alerts_user_idx").on(t.userId, t.createdAt.desc()),
  ],
);

/** Estado del bot de Telegram (último update leído con getUpdates). Una sola fila: id = 'telegram'. */
export const botState = pgTable("bot_state", {
  id: text("id").primaryKey(),
  lastUpdateId: bigint("last_update_id", { mode: "number" }).notNull().default(0),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/** Resultados de búsqueda que la extensión capturó en una tienda (se muestran en /buscar ~2 h). */
export const searchCaptures = pgTable(
  "search_captures",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull(),
    /** Consulta normalizada (tokens unidos por espacio) para emparejar con /buscar?q=. */
    queryKey: text("query_key").notNull(),
    storeId: text("store_id")
      .notNull()
      .references(() => stores.id),
    results: jsonb("results").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("search_captures_user_query_idx").on(t.userId, t.queryKey, t.createdAt.desc())],
);

// ─── Radar de ofertas (Telegram) ─────────────────────────────────────────────

export const dealSourceKindEnum = pgEnum("deal_source_kind", ["channel", "group"]);

/** Canal público (id "c:<handle>") o grupo con el bot (id "g:<chat_id>"). Compartido entre usuarios. */
export const dealChannels = pgTable("deal_channels", {
  id: text("id").primaryKey(),
  kind: dealSourceKindEnum("kind").notNull(),
  handle: text("handle"),
  chatId: bigint("chat_id", { mode: "number" }),
  title: text("title"),
  lastPostId: bigint("last_post_id", { mode: "number" }).notNull().default(0),
  lastCheckedAt: ts("last_checked_at"),
  lastError: text("last_error"),
  createdAt: createdAt(),
});

export const dealSubscriptions = pgTable(
  "deal_subscriptions",
  {
    userId: uuid("user_id").notNull(),
    channelId: text("channel_id")
      .notNull()
      .references(() => dealChannels.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.channelId] })],
);

export const dealPosts = pgTable(
  "deal_posts",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    channelId: text("channel_id")
      .notNull()
      .references(() => dealChannels.id, { onDelete: "cascade" }),
    externalId: bigint("external_id", { mode: "number" }).notNull(),
    postedAt: ts("posted_at").notNull(),
    text: text("text").notNull(),
    /** Fichas de tiendas soportadas encontradas en el mensaje: [{url, storeId, storeName}]. */
    storeLinks: jsonb("store_links").notNull().default(sql`'[]'::jsonb`),
    /** Todos los links del mensaje (también de tiendas no soportadas), ya resueltos si venían acortados. */
    links: text("links").array().notNull().default(sql`'{}'::text[]`),
    prices: integer("prices").array().notNull().default(sql`'{}'::integer[]`),
    discountPct: integer("discount_pct"),
    flags: text("flags").array().notNull().default(sql`'{}'::text[]`),
    /** Reacciones y respuestas (grupos leídos con la cuenta dedicada; se actualizan durante 6 h). */
    reactions: integer("reactions").notNull().default(0),
    replies: integer("replies").notNull().default(0),
    /** Huella para no avisar la misma oferta publicada en varios grupos. */
    fingerprint: text("fingerprint"),
    /** Nombre del canal o grupo PRIVADO desde donde alguien lo reenvió (null: no es reenviado o el origen es público). */
    privateFrom: text("private_from"),
    /** Mensaje al que responde (id de Telegram), para saber a qué oferta le piden el link. */
    replyTo: bigint("reply_to", { mode: "number" }),
    /** Foto para el aviso: URL https (canales públicos) o "tg" (se descarga con la cuenta dedicada al avisar). */
    photo: text("photo"),
    /** Título de la vista previa del link (nombre del producto en la tienda). */
    previewTitle: text("preview_title"),
    /** Cuándo la IA leyó la foto (ofertas publicadas como imagen). null = sin leer. */
    imageReadAt: ts("image_read_at"),
    /** ¿Sigue viva? Solo para ofertas enviadas (live-deals.ts): in (mismo precio o menos) · up (subió) · out (agotada). */
    liveState: text("live_state").$type<"in" | "up" | "out">(),
    livePrice: integer("live_price"),
    /** De dónde salió: canal (publicada de nuevo), grupo (respondieron), tienda o solotodo. */
    liveVia: text("live_via").$type<"canal" | "grupo" | "tienda" | "solotodo">(),
    /** Link directo a la tienda, si se encontró. */
    liveUrl: text("live_url"),
    /** De cuándo es ese dato. */
    liveAt: ts("live_at"),
    /** Última vez que se intentó (aunque no se haya podido confirmar nada). */
    liveTriedAt: ts("live_tried_at"),
    /** Ficha corta ya calculada al guardar (para listar sin bajar el texto completo). */
    store: text("store"),
    title: text("title"),
    priceNow: integer("price_now"),
    priceBefore: integer("price_before"),
    /** Identidad del producto en deal_prices: su link y su nombre (ver core/radar/prices.ts). */
    priceKeys: bigint("price_keys", { mode: "number" }).array().notNull().default(sql`'{}'::bigint[]`),
    /** Señales de Telegram: vistas, reenvíos y reacciones negativas (👎, 💩…; `reactions` solo cuenta las demás). */
    views: integer("views").notNull().default(0),
    forwards: integer("forwards").notNull().default(0),
    badReactions: integer("bad_reactions").notNull().default(0),
    /** Fijado en su grupo o canal ahora mismo. */
    pinned: boolean("pinned").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("deal_posts_channel_ext_uq").on(t.channelId, t.externalId),
    index("deal_posts_posted_idx").on(t.postedAt.desc()),
  ],
);

/**
 * Historial de precios propio: el precio más bajo de cada producto por día, según lo que publican los canales y el
 * "Precio histórico" que traen sus mensajes. Compacto a propósito (un número por producto, no su nombre ni su link).
 */
export const dealPrices = pgTable(
  "deal_prices",
  {
    key: bigint("key", { mode: "number" }).notNull(),
    day: date("day").notNull(),
    price: integer("price").notNull(),
  },
  (t) => [primaryKey({ columns: [t.key, t.day] })],
);

/** Pedidos: "avísame si sale una freidora bajo $40.000" (bot o página Radar). */
export const dealRequests = pgTable(
  "deal_requests",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    userId: uuid("user_id").notNull(),
    query: text("query").notNull(),
    maxPrice: integer("max_price"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("deal_requests_user_query_uq").on(t.userId, t.query)],
);

/**
 * Cupones mencionados en canales y grupos (pestaña Cupones). Uno por código y tienda: si se repite,
 * se actualiza cuándo se vio por última vez y el mensaje de origen.
 */
export const dealCoupons = pgTable(
  "deal_coupons",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    code: text("code").notNull(),
    /** Tienda detectada en el mensaje; null si el mensaje no la dice. */
    store: text("store"),
    /** Para la unicidad (store o ""). */
    storeKey: text("store_key").notNull().default(""),
    benefit: text("benefit"),
    minPurchase: integer("min_purchase"),
    postId: bigint("post_id", { mode: "number" }).references(() => dealPosts.id, { onDelete: "set null" }),
    channelId: text("channel_id")
      .notNull()
      .references(() => dealChannels.id, { onDelete: "cascade" }),
    firstSeenAt: ts("first_seen_at").notNull().defaultNow(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
    /** Ya no funciona: marcado por un usuario ("usuario"), porque en el grupo lo dijeron ("grupo") o porque Odum movió el tema a vencidos ("odum"). */
    expiredAt: ts("expired_at"),
    expiredReason: text("expired_reason"),
  },
  (t) => [uniqueIndex("deal_coupons_code_store_uq").on(t.code, t.storeKey), index("deal_coupons_seen_idx").on(t.lastSeenAt.desc())],
);

/** Resúmenes con IA de temas que se calentaron en un chat ("están hablando de la tarjeta Mach..."). */
export const dealSummaries = pgTable(
  "deal_summaries",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    channelId: text("channel_id")
      .notNull()
      .references(() => dealChannels.id, { onDelete: "cascade" }),
    /** Palabra que agrupó la conversación ("mach", "creatina"). */
    topic: text("topic").notNull(),
    title: text("title").notNull(),
    bullets: text("bullets").array().notNull().default(sql`'{}'::text[]`),
    /** La IA dijo que tiene información concreta (si no, no se avisa ni se muestra). */
    useful: boolean("useful").notNull().default(false),
    messageCount: integer("message_count").notNull().default(0),
    /** Primer mensaje del tema (para el link al chat). */
    firstExternalId: bigint("first_external_id", { mode: "number" }),
    notifiedAt: ts("notified_at"),
    createdAt: createdAt(),
  },
  (t) => [index("deal_summaries_channel_idx").on(t.channelId, t.createdAt.desc())],
);

export const dealMatches = pgTable(
  "deal_matches",
  {
    userId: uuid("user_id").notNull(),
    postId: bigint("post_id", { mode: "number" })
      .notNull()
      .references(() => dealPosts.id, { onDelete: "cascade" }),
    reasons: text("reasons").array().notNull(),
    productIds: uuid("product_ids").array().notNull().default(sql`'{}'::uuid[]`),
    /** Avisada como "oferta destacada" (cuenta para el tope diario). */
    hot: boolean("hot").notNull().default(false),
    /** 👍 (1) o 👎 (-1) en el aviso de Telegram; enseña qué ofertas mandar. */
    vote: smallint("vote"),
    /** Cuándo se procesó el aviso. También lo tienen las que NO se mandaron (repetidas, agotadas, en pausa). */
    notifiedAt: ts("notified_at"),
    /** Cuándo salió de verdad por Telegram o correo (página Radar → Enviadas). */
    sentAt: ts("sent_at"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.postId] }), index("deal_matches_user_idx").on(t.userId, t.createdAt.desc())],
);

// ─── Fase 7: eventos de descuento y listas ──────────────────────────────────

/** Calendario de eventos (CyberDay, Black Friday...). Editable en /estado; sube la frecuencia de revisión. */
export const saleEvents = pgTable("sale_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  startsOn: ts("starts_on").notNull(),
  endsOn: ts("ends_on").notNull(),
  /** Intervalo máximo de revisión durante el evento (min). */
  checkIntervalMin: integer("check_interval_min").notNull().default(120),
  /** Fechas aún no confirmadas por las tiendas. */
  tentative: boolean("tentative").notNull().default(true),
  createdAt: createdAt(),
});

/** Listas / colecciones ("Navidad", "Setup escritorio") con presupuesto total. */
export const collections = pgTable(
  "collections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull(),
    name: text("name").notNull(),
    budget: integer("budget"),
    /** Total que ya se avisó como "bajo el presupuesto" (para no repetir). */
    notifiedTotal: integer("notified_total"),
    createdAt: createdAt(),
  },
  (t) => [index("collections_user_idx").on(t.userId)],
);

export const collectionItems = pgTable(
  "collection_items",
  {
    collectionId: uuid("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    watchId: uuid("watch_id")
      .notNull()
      .references(() => watches.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.collectionId, t.watchId] })],
);

/** Lista de compras: cosas sueltas ("leche sin lactosa 1 litro"), no productos seguidos. */
export const shoppingItems = pgTable(
  "shopping_items",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    userId: uuid("user_id").notNull(),
    name: text("name").notNull(),
    qty: integer("qty").notNull().default(1),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("shopping_items_user_name_uq").on(t.userId, t.name)],
);

/** Bytes que cada programa bajó de la base por día: aproxima el tráfico que cobra Supabase (ver usage.ts). */
export const usageDaily = pgTable(
  "usage_daily",
  {
    day: date("day").notNull(),
    source: text("source").notNull(),
    bytes: bigint("bytes", { mode: "number" }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.day, t.source] })],
);

// ─── IAs propias (claves pegadas en Ajustes) ────────────────────────────────

/**
 * Claves de IA que la persona pegó en Ajustes. La clave NO está aquí: va cifrada en Supabase Vault
 * (vault.secrets) y esta fila guarda solo su id y los últimos 4 caracteres para mostrarla.
 */
export const aiKeys = pgTable(
  "ai_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull(),
    /** gemini | groq | cerebras | mistral | openrouter | custom */
    provider: text("provider").notNull(),
    /** Modelo elegido (si no, el de por defecto de esa IA). */
    model: text("model"),
    /** Solo "custom": URL https compatible con OpenAI. */
    baseUrl: text("base_url"),
    /** Nombre para mostrar (solo "custom"). */
    label: text("label"),
    secretId: uuid("secret_id").notNull(),
    hint: text("hint").notNull(),
    position: integer("position").notNull().default(0),
    lastOkAt: ts("last_ok_at"),
    lastError: text("last_error"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("ai_keys_user_provider_uq").on(t.userId, t.provider)],
);

// ─── Buscador profundo de cupones ────────────────────────────────────────────

/**
 * Una búsqueda de cupones pedida desde la web. La parte de internet la hace la web al tiro (o el radar, si la
 * web no tiene una IA que busque); la de Telegram la hace el radar con la cuenta dedicada (tarda unos minutos).
 * Se guardan los candidatos sin juntar: la confianza se calcula al mostrarlos, con la fecha de ese día.
 */
export const couponHunts = pgTable(
  "coupon_hunts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull(),
    /** Tienda buscada ("" = todas). */
    store: text("store").notNull().default(""),
    /** Producto o categoría (opcional). */
    extra: text("extra"),
    /** pending | running | done | error | skipped */
    webStatus: text("web_status").notNull().default("pending"),
    telegramStatus: text("telegram_status").notNull().default("pending"),
    webStartedAt: ts("web_started_at"),
    /** Avisar por Telegram cuando terminen las dos partes (se apaga al avisar). */
    notify: boolean("notify").notNull().default(false),
    /** La pidió la búsqueda diaria, no la persona. */
    auto: boolean("auto").notNull().default(false),
    /** Códigos ya mostrados en el chat (no se repiten en el aviso final). */
    sentCodes: text("sent_codes").array().notNull().default(sql`'{}'::text[]`),
    /** HuntCandidate[] (ver @rastreador/core coupon-hunt). */
    candidates: jsonb("candidates").notNull().default(sql`'[]'::jsonb`),
    /** Pasos para mostrar: [{at, text}]. */
    log: jsonb("log").notNull().default(sql`'[]'::jsonb`),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("coupon_hunts_user_idx").on(t.userId, t.createdAt.desc())],
);

/**
 * BIN (6 primeros dígitos) que los grupos publican para decir qué tarjetas aplican a un descuento bancario.
 * Solo identifica banco y tipo de tarjeta; nunca se guardan más de 6 dígitos (ver core/radar/bins.ts).
 */
export const dealBins = pgTable(
  "deal_bins",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    bin: text("bin").notNull(),
    bank: text("bank"),
    store: text("store"),
    /** Siempre "": hay una sola fila por BIN (antes era una por BIN y tienda). */
    storeKey: text("store_key").notNull().default(""),
    benefit: text("benefit"),
    /** credito | debito | prepago (lo dice el grupo o lo corrige una persona). */
    cardType: text("card_type"),
    /** black | signature | infinite | platinum | gold | clasica */
    cardTier: text("card_tier"),
    /** Tiendas para las que lo compartieron (solo informativo: el BIN es del banco). */
    stores: text("stores").array().notNull().default(sql`'{}'::text[]`),
    /** Cuántas veces dijeron en los grupos que funcionó o que no ("me sirvió", "no pasó"). */
    groupYes: integer("group_yes").notNull().default(0),
    groupNo: integer("group_no").notNull().default(0),
    /** Personas que lo agregaron a mano (lo ven aunque no venga de sus grupos). */
    addedBy: uuid("added_by").array().notNull().default(sql`'{}'::uuid[]`),
    postId: bigint("post_id", { mode: "number" }).references(() => dealPosts.id, { onDelete: "set null" }),
    /** null = agregado a mano. */
    channelId: text("channel_id").references(() => dealChannels.id, { onDelete: "cascade" }),
    firstSeenAt: ts("first_seen_at").notNull().defaultNow(),
    lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("deal_bins_bin_store_uq").on(t.bin, t.storeKey), index("deal_bins_seen_idx").on(t.lastSeenAt.desc())],
);

/** Remedios de farmacias sin buscador para programas: ficha pública y su último precio (pharmacy-catalog.ts). */
export const pharmacyItems = pgTable(
  "pharmacy_items",
  {
    url: text("url").primaryKey(),
    /** cruzverde · salcobrand · meki. */
    pharmacy: text("pharmacy").notNull(),
    title: text("title").notNull(),
    brand: text("brand"),
    active: text("active"),
    /** Nombre, principio activo y marca en minúsculas y sin tildes, para buscar. */
    search: text("search").notNull(),
    common: boolean("common").notNull().default(false),
    priceNormal: integer("price_normal"),
    priceOffer: integer("price_offer"),
    /** Solo con club o convenio. */
    priceCard: integer("price_card"),
    inStock: boolean("in_stock"),
    /** Convenios que marca la ficha: "fonasa", "misalcobrand". */
    programs: text("programs").array().notNull().default(sql`'{}'::text[]`),
    /** Última vez que apareció en el mapa de la farmacia. */
    seenAt: ts("seen_at").notNull().defaultNow(),
    /** Cuándo se leyó el precio, y la última vez que se intentó. */
    checkedAt: ts("checked_at"),
    triedAt: ts("tried_at"),
  },
  (t) => [index("pharmacy_items_turn_idx").on(t.pharmacy, t.triedAt)],
);

/** Catálogo de tiendas que no dejan buscar en el momento (Belsport). Se lee completo cada pocas horas. */
export const storeItems = pgTable(
  "store_items",
  {
    url: text("url").primaryKey(),
    storeId: text("store_id").notNull(),
    title: text("title").notNull(),
    sku: text("sku"),
    imageUrl: text("image_url"),
    /** Palabras del título ya normalizadas (ver tokenize), con un espacio a cada lado. */
    search: text("search").notNull(),
    priceNormal: integer("price_normal").notNull(),
    priceOffer: integer("price_offer"),
    inStock: boolean("in_stock").notNull().default(true),
    checkedAt: ts("checked_at").notNull().defaultNow(),
  },
  (t) => [index("store_items_store_idx").on(t.storeId, t.checkedAt)],
);

/** Anuncios de la portada de cada farmacia y los descuentos en remedios que nombran. Cada imagen se lee una vez. */
export const pharmacyBanners = pgTable("pharmacy_banners", {
  url: text("url").primaryKey(),
  /** ahumada · cruzverde · salcobrand. */
  pharmacy: text("pharmacy").notNull(),
  /** Descuentos leídos (BannerDeal[] de core). null = sin leer todavía. */
  deals: jsonb("deals"),
  tries: integer("tries").notNull().default(0),
  /** Última vez que estuvo publicado. Los de una misma revisión comparten la hora. */
  seenAt: ts("seen_at").notNull(),
});

/** "Me funcionó" / "No me funcionó" de cada persona sobre un BIN. */
export const dealBinVotes = pgTable(
  "deal_bin_votes",
  {
    binId: bigint("bin_id", { mode: "number" })
      .notNull()
      .references(() => dealBins.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull(),
    works: boolean("works").notNull(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("deal_bin_votes_uq").on(t.binId, t.userId)],
);
