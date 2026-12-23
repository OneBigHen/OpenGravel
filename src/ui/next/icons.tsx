const PATHS = {
  back: "m15 5-7 7 7 7",
  share: "M12 3v12M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6",
  down: "m6 9 6 6 6-6",
  save: "M6.5 4h11v16L12 15.8 6.5 20z",
  ride: "M5 20c0-5 14-4 14-9 0-4-9-3-9-7",
  library: "M5 5h14M5 10h14M5 15h9M5 20h9",
  gear: "M4 8h9M17 8h3M4 16h3M11 16h9M13 8a2 2 0 1 0 4 0 2 2 0 1 0-4 0M7 16a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
  here: "M12 3 5 20l7-3.6L19 20z",
  frame: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  draw: "M4 20l1-4L16 5l3 3L8 19z",
  file: "M12 4v11M8 11.5l4 3.5 4-3.5M6 19h12",
  pin: "M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11zM9.8 10a2.2 2.2 0 1 0 4.4 0 2.2 2.2 0 1 0-4.4 0",
  link: "M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  phone: "M8 3h8a1.5 1.5 0 0 1 1.5 1.5v15A1.5 1.5 0 0 1 16 21H8a1.5 1.5 0 0 1-1.5-1.5v-15A1.5 1.5 0 0 1 8 3M11 18h2",
  remove: "m6 6 12 12M18 6 6 18",
  other: "M19 8a8 8 0 1 0 1 7M19 3v5h-5",
} as const;

export function Icon({ name }: { readonly name: keyof typeof PATHS }) {
  return <svg className="og-next__icon" viewBox="0 0 24 24" aria-hidden="true"><path d={PATHS[name]} /></svg>;
}
