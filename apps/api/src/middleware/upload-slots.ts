import { atOnce } from './at-once.js';

/** One counter for the website and the network drive: every upload sits on the disk until Google has it. */
export const uploadSlots = atOnce(20, 6);
