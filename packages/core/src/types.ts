/** Precios siempre en pesos chilenos enteros (sin decimales). */
export type CLP = number;

export const PRICE_SOURCES = ["api", "feed", "pricto", "server", "ai", "extension", "manual"] as const;
export type PriceSource = (typeof PRICE_SOURCES)[number];

export const STOCK_STATUSES = ["in_stock", "preorder", "out_of_stock", "discontinued", "unknown"] as const;
export type StockStatus = (typeof STOCK_STATUSES)[number];

export const SELLER_TYPES = ["official", "store", "third_party"] as const;
export type SellerType = (typeof SELLER_TYPES)[number];

/** Los tres precios que muestran las tiendas chilenas, siempre por separado. */
export interface PriceFields {
  /** Precio "antes" / normal. */
  priceNormal?: CLP;
  /** Precio oferta / internet. */
  priceOffer?: CLP;
  /** Precio con tarjeta de la tienda (CMR, Ripley, Cencosud...). */
  priceCard?: CLP;
  cardName?: string;
}

export interface ProductSnapshot extends PriceFields {
  url: string;
  title: string;
  brand?: string;
  sku?: string;
  ean?: string;
  imageUrl?: string;
  stockStatus: StockStatus;
  seller?: string;
  sellerType?: SellerType;
  isOfficialStore?: boolean;
  sellerReputation?: string;
  shippingInfo?: string;
  source: PriceSource;
  fetchedAt: Date;
}

export interface PriceHistory {
  /** low: mínimo recién alcanzado · repeat: igual a su mínimo · near: cerca · above: ha estado más barato. */
  verdict: "low" | "repeat" | "near" | "above" | "unknown";
  minPrice?: number;
  /** AAAA-MM-DD */
  minDate?: string;
  since?: string;
}

export interface SearchResult extends PriceFields {
  storeId: string;
  url: string;
  title: string;
  brand?: string;
  sku?: string;
  ean?: string;
  imageUrl?: string;
  stockStatus: StockStatus;
  seller?: string;
  sellerType?: SellerType;
  /** Si el precio vino de SoloTodo: id de la publicación allá (para actualizarlo después). */
  solotodoEntityId?: number;
  /** Producto de SoloTodo: publicaciones con el mismo id son el mismo producto (y distinto id = distinta versión). */
  solotodoProductId?: number;
  /** Palabras extra para buscar que no van en el título (p. ej. "Hombre", "Unisex" de las etiquetas de la tienda). */
  keywords?: string[];
  /** Precio ya conocido (de un seguimiento), no de una búsqueda en vivo: cuándo se revisó. */
  checkedAt?: Date;
  /** Publicaciones casi iguales de la misma tienda que se juntaron en esta (la más barata). */
  similar?: number;
  /** Las publicaciones que se juntaron en esta, para poder verlas todas. */
  others?: { url: string; title: string; price?: number; seller?: string }[];
  /** Google Shopping: ficha para pedir los links directos de las tiendas (solo en el servidor). */
  googleToken?: string;
  /** Precio de hoy contra el más bajo registrado (ver price-check.ts). */
  history?: PriceHistory;
  /** La tienda lo marca como compra internacional (llega desde otro país): el buscador no lo muestra. */
  international?: boolean;
}
