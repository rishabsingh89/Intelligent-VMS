const paths: Record<string, string> = {
  alerts: "M12 3l10 18H2z M12 9v5 M12 17v1",
  analytics: "M3 3v18h18 M7 16v-5 M12 16V7 M17 16v-8",
  management: "M3 5h18v14H3z M7 9h4 M7 13h4 M15 9h2 M15 13h2",
  storage: "M3 4h18v6H3z M3 14h18v6H3z M7 7h1 M7 17h1",
  settings: "M4 7h16 M4 17h16 M9 4v6 M15 14v6",
  dashboard: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  cameras: "M3 6h12v12H3z M15 10l6-4v12l-6-4",
  search: "M16 10a6 6 0 1 1-12 0 6 6 0 0 1 12 0 M14.5 14.5L20 20",
  location: "M19 10c0 5-7 10-7 10s-7-5-7-10a7 7 0 1 1 14 0z M14 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0z",
  more: "M5 12h1 M11.5 12h1 M18 12h1",
  focus: "M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5 M10 10h4v4h-4z",
  move: "M12 3v18 M3 12h18 M9 6l3-3 3 3 M9 18l3 3 3-3 M6 9l-3 3 3 3 M18 9l3 3-3 3",
  recordings: "M4 3h16v18H4z M9 8l7 4-7 4z",
  system: "M7 7h10v10H7z M9 1v6 M15 1v6 M9 17v6 M15 17v6 M1 9h6 M1 15h6 M17 9h6 M17 15h6",
  users: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M22 21v-2a4 4 0 0 0-3-4 M16 3a4 4 0 0 1 0 8",
  roles: "M12 3l8 3v6c0 5-8 9-8 9s-8-4-8-9V6z M8 12l3 3 5-6",
  audit: "M8 3h12v18H4V7 M8 3v4H4 M8 11h8 M8 15h8 M8 18h5",
};
export default function Icon({ name }: { name: string }) {
  return <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name] ?? paths.dashboard} /></svg>;
}
