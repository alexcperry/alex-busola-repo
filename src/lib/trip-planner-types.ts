/** Shared contract for a public-web itinerary. Unknown values stay null. */
export type PlannerKind = 'flight' | 'stay' | 'transfer' | 'activity';
export interface PlannerBrief {
  origin: string | null; destination: string | null; startDate: string | null; endDate: string | null;
  adults: number | null; children?: number | null; rooms?: number | null;
  budget: number | null; currency: string | null;
  interests: string[]; pinnedInterests: string[];
  stops?: {city:string;checkIn:string}[]; roomOccupancies?:number[];
  categories?: PlannerKind[]; noExtras?: boolean; preferences?: string[];
}
export type PlannerBasis = 'party_total' | 'roundtrip_per_person' | 'oneway_per_person' | 'per_room_night' | 'per_person_night' | 'per_person' | 'transfer_oneway_per_person' | 'transfer_oneway_party' | 'unknown';
/** Server-verified citations from AI interpretation of actually retrieved public pages. */
export interface PlannerSemanticProof {
  contract:'public-source-semantics-v1';sourceUrl:string;productUrl:string;observedAt:string;
  priceRole:'base_product';basis:PlannerBasis;amount:number;currency:string;
  conversion?:{originalAmount:number;originalCurrency:string;targetCurrency:string;rate:number;date:string;sourceUrl:string};
  components?:PlannerSemanticProof[];
  calculation?:{operation:'sum_one_way_fares';amount:number;currency:string};
  facts?:{tag:string;quote:string}[];
  productQuote:string;priceQuote:string;unitQuote:string;applicabilityQuote:string;locationQuote?:string;tableBinding?:{table:number;row:number;column:number;header:string;value:string;label:string};
  geographicContext?:{place:string;region:string;sourceUrl:string;quote:string;observedAt:string};
  readerProvider?:string;readerModel?:string;
}
export interface PlannerOffer {
  semanticProof?:PlannerSemanticProof;
  sourceSlot?:string;
  id: string; kind: PlannerKind; title: string; url: string; observedAt: string;
  amount: number | null; currency: string | null; basis: PlannerBasis;
  /** Date/party match relates only to a public price; none of these represent booking confirmation. */
  matched: boolean; fromPrice: boolean; note?: string; tags?: string[];
  /** An absolute scheduled time only when the source supplied it. */
  startsAt?: string; endsAt?: string; relatedUrls?: string[];
  /** Enables an optional cabin comparison only when independently present on source rows. */
  fare?: { cabin: 'economy' | 'business' | 'other'; origin: string; destination: string;
    outboundDate: string; returnDate: string; travelers: number; feesIncluded: boolean;
    /** Comparable refundability, change conditions and bags backed by the public source. */
    conditionsKey: string; itineraryKey?: string; benefit?: string; };
}
