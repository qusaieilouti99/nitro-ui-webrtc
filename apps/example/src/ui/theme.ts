import serif from '../assets/fonts/HedvigLettersSerif.ttf'
import mono from '../assets/fonts/IBMPlexMono-Medium.ttf'

/**
 * The nitro-ui.com palette, as `0xRRGGBBAA`.
 * Paper and ink for pages, the dark set for anything drawn over live video.
 */
export const color = {
  paper: 0xf3f0e8ff,
  card: 0xfaf8f3ff,
  strip: 0xebe5daff,
  rule: 0xe4d5c8ff,
  ink: 0x3b2720ff,
  muted: 0x7a685eff,
  accent: 0xff5a0bff,
  accentText: 0xd94a00ff,
  danger: 0xc7321bff,

  stage: 0x1a120eff,
  stageStrip: 0x2b1f18ff,
  stageRule: 0x3a2a22ff,
  onStage: 0xf3f0e8ff,
  onStageMuted: 0xb3a396ff,
  scrim: 0x1a120eb3,
  hangUp: 0xe5391cff,

  clear: 0x00000000,
} as const

/** Display serif for headlines, mono for identifiers and live readouts. Body text uses the system font. */
export const font = { serif, mono } as const

export const radius = { control: 8, card: 12, stage: 18 } as const

/** Page gutter, shared by every screen. */
export const gutter = 20
