export interface Person {
  id: number | null;
  nameRomaji: string | null;
  nameKanji: string | null;
  nameKana: string | null;
  imageUrl: string | null;
}

export interface Named {
  id: number | null;
  nameEn: string | null;
  nameJa: string | null;
}

export interface ScrapedMetadata {
  source: 'r18dev' | 'dmm-cdn' | 'javcodex' | 'javlibrary' | 'javdb';
  contentId: string;
  /** DVD id as reported by the source (often null for digital-only VR titles). */
  dvdId: string | null;
  titleEn: string | null;
  titleEnMachine: boolean;
  titleJa: string | null;
  description: string | null;
  releaseDate: string | null;
  runtimeMins: number | null;
  maker: Named | null;
  label: Named | null;
  series: Named | null;
  directors: Person[];
  actresses: Person[];
  genres: Named[];
  jacketFullUrl: string | null;
  jacketThumbUrl: string | null;
  gallery: { full: string; thumb: string | null }[];
  sampleUrl: string | null;
  raw: unknown;
}
