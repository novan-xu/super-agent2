import type { CSSProperties, ReactNode } from "react";

const shapes = {
  pick: <path d="m5 3 14 10-7 1-3 7z" />,
  ellipse: <ellipse cx="12" cy="12" rx="9" ry="7" />,
  rectangle: <rect x="4" y="5" width="16" height="14" rx="1.5" />,
  arrowUpRight: <path d="m5 19 14-14M8 5h11v11" />,
  reset: <path d="M3 5v6h6M3.3 11a9 9 0 1 1 2.3 7" />,
  undo: <path d="m9 5-5 5 5 5m-5-5h9a6 6 0 0 1 6 6v2" />,
  link: <path d="m10 14 4-4m-4.5 6.5-1 1a3.5 3.5 0 0 1-5-5l3-3a3.5 3.5 0 0 1 5 0m3-2 1-1a3.5 3.5 0 0 1 5 5l-3 3a3.5 3.5 0 0 1-5 0" />,
  screen: <><rect x="3" y="4.5" width="18" height="12" rx="2" /><path d="M12 16.5V20m-4 0h8" /></>,
  chat: <path d="M4 5.5h16v10.5H10l-5 4v-4H4z" />,
  inbox: (
    <>
      <path d="M3 13.5h5l1.5 2.5h5l1.5-2.5h5" />
      <path d="M5.5 5h13L21 13.5V19H3v-5.5z" />
    </>
  ),
  history: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  memory: <path d="M6.5 3.5h11v17L12 16.5l-5.5 4z" />,
  flow: <><rect x="3.5" y="4" width="6" height="5" rx="1.2" /><rect x="14.5" y="4" width="6" height="5" rx="1.2" /><rect x="9" y="15" width="6" height="5" rx="1.2" /><path d="M6.5 9v2.5h11V9M12 11.5V15" /></>,
  calendar: <><rect x="4" y="5.5" width="16" height="14" rx="2" /><path d="M4 10h16M8 3.5v4m8-4v4m-7 6h3v3" /></>,
  compose: (
    <>
      <path d="M4 20h4L19 9l-4-4L4 16z" />
      <path d="M13.5 6.5l4 4" />
    </>
  ),
  gear: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.5v2.2M12 19.3v2.2M4.6 4.6l1.6 1.6M17.8 17.8l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.6 19.4l1.6-1.6M17.8 6.2l1.6-1.6" />
    </>
  ),
  send: <path d="M12 19V5M6 11l6-6 6 6" />,
  reply: <path d="M9 5L4 10l5 5M4 10h9a6 6 0 0 1 6 6v2" />,
  stop: <rect x="7" y="7" width="10" height="10" rx="1.5" />,
  chev: <path d="M9.5 6l6 6-6 6" />,
  more: <path d="M5 12h.01M12 12h.01M19 12h.01" />,
  menu: <path d="M4 6h16M4 12h16M4 18h16" />,
  down: <path d="M6 9.5l6 6 6-6" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  question: <><path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719" /><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3M12 17h.01" /></>,
  sort: <path d="m3 16 4 4 4-4M7 20V4m4 0h10M11 8h7m-7 4h4" />,
  bell: <path d="M9.5 20h5M5 16h14l-1.5-2.5V9a5.5 5.5 0 0 0-11 0v4.5z" />,
  todos: <path d="M9 17c0-4-4-4-4-9a7 7 0 0 1 14 0c0 5-4 5-4 9H9Zm0 3h6m-4 2h2" />,
  grip: <path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" />,
  x: <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  fit: <><path d="M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5" /><rect x="8" y="8" width="8" height="8" rx="1" /></>,
  braces: <path d="M10 4H8a2 2 0 0 0-2 2v3a3 3 0 0 1-3 3 3 3 0 0 1 3 3v3a2 2 0 0 0 2 2h2m4-16h2a2 2 0 0 1 2 2v3a3 3 0 0 0 3 3 3 3 0 0 0-3 3v3a2 2 0 0 1-2 2h-2" />,
  picture: <><rect x="3.5" y="4" width="17" height="16" rx="2" /><circle cx="9" cy="9" r="1.5" /><path d="m4 17 4-4 3 2.5 4-5 5 5" /></>,
  text: <path d="M5 5h14M12 5v14m-4 0h8" />,
  alert: (
    <>
      <path d="M12 4l9 15.5H3z" />
      <path d="M12 10v4M12 17h.01" />
    </>
  ),
  terminal: (
    <>
      <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
      <path d="M7 10l3 2.5L7 15M12.5 15H17" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8.5" r="3.5" />
      <path d="M5 20c.7-3.7 3.4-5.5 7-5.5s6.3 1.8 7 5.5" />
    </>
  ),
  folder: <path d="M3 7.5a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />,
  swap: <path d="M4 8h13l-3.5-3.5M20 16H7l3.5 3.5" />,
  clip: <path d="M19.5 11.5l-7.6 7.6a4.6 4.6 0 0 1-6.5-6.5l8.2-8.2a3.1 3.1 0 0 1 4.4 4.4l-8.2 8.2a1.5 1.5 0 0 1-2.2-2.2l7.4-7.4" />,
  doc: (
    <>
      <path d="M6 3.5h8l4 4v13H6z" />
      <path d="M14 3.5v4h4M9 12h6M9 15.5h6" />
    </>
  ),
  back: <path d="M15 5l-7 7 7 7" />,
  panel: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M9 5v14" /></>,
  filter: <path d="M4 5h16l-6 7v5l-4 2v-7z" />,
  sliders: <path d="M4 6h16m-11-3v6M4 12h16m-5-3v6M4 18h16m-12-3v6" />,
  ext: <path d="M8 16L16 8M9.5 8H16v6.5" />,
  download: <path d="M12 3.5v11m-4-4 4 4 4-4M5 16v4h14v-4" />,
  machine: (
    <>
      <rect x="3" y="4.5" width="18" height="12" rx="1.5" />
      <path d="M8.5 20h7M12 16.5V20" />
    </>
  ),
  pr: (
    <>
      <circle cx="6.5" cy="6" r="2" />
      <circle cx="6.5" cy="18" r="2" />
      <circle cx="17.5" cy="18" r="2" />
      <path d="M6.5 8v8M17.5 16V10a3 3 0 0 0-3-3h-3" />
      <path d="M13.5 4.5L11 7l2.5 2.5" />
    </>
  ),
  repo: (
    <>
      <path d="M5.5 18.5V5.5a2 2 0 0 1 2-2h11v14h-11a2 2 0 0 0-2 2 2 2 0 0 0 2 2h11" />
      <path d="M9 7.5h6" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4 4" />
    </>
  ),
  cpu: <><rect x="6" y="6" width="12" height="12" rx="2" /><path d="M10 10h4v4h-4zM9 3v3m6-3v3M9 18v3m6-3v3M3 9h3m-3 6h3m12-6h3m-3 6h3" /></>,
  hub: (
    <>
      <circle cx="12" cy="12" r="2.5" />
      <circle cx="5" cy="5" r="1.5" />
      <circle cx="19" cy="5" r="1.5" />
      <circle cx="5" cy="19" r="1.5" />
      <circle cx="19" cy="19" r="1.5" />
      <path d="M6.2 6.2l3.9 3.9M17.8 6.2l-3.9 3.9M6.2 17.8l3.9-3.9M17.8 17.8l-3.9-3.9" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4" />
    </>
  ),
  connect: (
    <>
      <path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1" />
      <path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" />
    </>
  ),
  copy: (
    <>
      <rect x="8.5" y="8.5" width="11" height="11" rx="2" />
      <path d="M15.5 8.5v-3a1 1 0 0 0-1-1h-9a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h3" />
    </>
  ),
  up: <path d="M6 14.5l6-6 6 6" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof shapes;

export function Icon({ name, size }: { readonly name: IconName; readonly size?: number }) {
  return (
    <svg
      className="ui-icon"
      style={size === undefined ? undefined : ({ "--icon-size": `${size}px`, width: size, height: size } as CSSProperties)}
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {shapes[name]}
    </svg>
  );
}

export function Logo({ size = 22 }: { readonly size?: number }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <rect width="24" height="24" rx="6" fill="#ffffff" stroke="#dddddd" strokeWidth=".3" />
      <g transform="translate(2.16 2.16) scale(.82)">
        <circle cx="12" cy="12" r="3.3" fill="#1a1917" />
        <path d="M19.24 10.06A7.5 7.5 0 1 1 13.94 4.76" fill="none" stroke="#1a1917" strokeWidth="2" strokeLinecap="round" />
        <circle cx="17.4" cy="6.6" r="2.1" fill="var(--accent)" />
      </g>
    </svg>
  );
}
