/** One press of "I accept", with what was shown and where. Holds no notes and no personal data. */
export type TermsAcceptance = {
  termsVersion: string;
  /** The notice exactly as shown. */
  noticeText: string;
  disclaimerUrl: string;
  /** ISO 8601, UTC. */
  acceptedAt: string;
  /** The local time zone, so the time can be read as the user saw it. */
  timeZone: string;
  pluginVersion: string;
  panelVersion: string;
  /** Unknown when Logseq does not say. */
  logseqVersion: string | null;
  platform: string;
};

/** Every acceptance, oldest first: a new terms version adds one and keeps the earlier ones. */
export type TermsRecord = {
  format: number;
  acceptances: TermsAcceptance[];
};

/** The FileStorage calls this needs, so tests can fake them. */
export type TermsStorage = {
  getItem(key: string): Promise<unknown>;
  setItem(key: string, value: string): Promise<void>;
  hasItem(key: string): Promise<boolean>;
};

export type TermsNoticeOptions = {
  doc: Document;
  host: HTMLElement;
  storage: TermsStorage;
  openLink: (url: string) => void;
  /** Facts about this install, filled into the record when "I accept" is pressed. */
  environment: () => Promise<Pick<TermsAcceptance, 'pluginVersion' | 'panelVersion' | 'logseqVersion' | 'platform'>>;
};
