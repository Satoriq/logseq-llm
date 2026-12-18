import type { Appearance } from '../../contracts/plugin-contracts';

export type AppearanceInput = Partial<Record<keyof Appearance, unknown>>;
