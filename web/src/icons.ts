// Small, shared set of line drawings on a 24-unit grid.
const paths = {
  arrow: "M3 12h17m-7-7 7 7-7 7",
  back: "M21 12H4m7 7-7-7 7-7",
  down: "M12 3v17m-7-7 7 7 7-7",
  up: "M12 21V4m-7 7 7-7 7 7",
  out: "M5 19 19 5M6 5h13v13",
  expand: "m6 9 6 6 6-6",
  menu: "M2 8h20M2 16h20",
  close: "M5 5l14 14M19 5 5 19",
  globe: "M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0ZM2 12h20M12 2c-6 5-6 15 0 20 6-5 6-15 0-20Z",
  card: "M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2ZM6 15h4m6-6q2 3 0 6m-3-5q1.4 2 0 4",
  waves: "M17 2q7 10 0 20M13 5q5 7 0 14M9 7q3.5 5 0 10M5 9q2 3 0 6",
  plus: "M12 4v16M4 12h16",
  check: "m4 12 5 5 11-11",
  verified: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM7 12l3 3 7-7",
  shield: "M12 2 3 5v6q1 8 9 11 8-3 9-11V5ZM8 12l2.5 2.5L16 9",
  replay: "M3 11a9 9 0 1 1 3 8M3 4v7h7",
  copy: "M9 8h10q2 0 2 2v10q0 2-2 2H9q-2 0-2-2V10q0-2 2-2Zm-6 8V4q0-2 2-2h10",
  info: "M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0ZM12 11v5m0-9v.4",
  search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0Zm-2 5.5 5 5",
  people: "M13 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM2 20q0-5 7-5t7 5m1-16a4 4 0 0 1 0 8m1 3q4 1 4 5",
  visit: "M3 10 12 2l9 8v10q0 1-1 1H4q-1 0-1-1ZM12 10v7m-3.5-3.5h7",
  outcomes: "M8 5H6q-2 0-2 2v13q0 2 2 2h12q2 0 2-2V7q0-2-2-2h-2M8 3q0-1 1-1h6q1 0 1 1v3H8Zm.5 11 2.5 2.5 5-5",
  payouts: "M20 9V7H5a2 2 0 0 1 0-4h13v4M3 5v14q0 2 2 2h15v-4m1-6h-5a3 3 0 0 0 0 6h5q1 0 1-1v-4q0-1-1-1Zm-4 3h-.5",
  clock: "M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0ZM12 6v6l4 2",
  program: "M3 21h18M5 17v-6m7 6v-6m7 6v-6M2 8l10-6 10 6Z",
  play: "M6.5 4.9a1 1 0 0 1 1.53-.85l12 7.1a1 1 0 0 1 0 1.7l-12 7.1a1 1 0 0 1-1.53-.85Z",
  stellar: "M2 16 22 6M2 12 22 2M4 11a8.5 8.5 0 0 1 13-6M7 19a8.5 8.5 0 0 0 13-8",
  offline: "M2 2l20 20M2 9q1-1 3-2m5-2q6-1 12 4M5 13q1-2 5-2m6 0 3 2M9 17q3-2 6 0m-3 3v.5",
} as const;

export type Icon = keyof typeof paths;

export function icon(name: Icon, size = 20) {
  return `<svg width="${size}" height="${size}" class="icon icon-${name}" viewBox="0 0 24 24" fill="${name === "play" ? "currentColor" : "none"}" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
}
