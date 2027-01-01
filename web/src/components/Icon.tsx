export type IconName =
  | "activity"
  | "alert"
  | "check"
  | "chevronRight"
  | "chevronDown"
  | "clock"
  | "close"
  | "command"
  | "database"
  | "diff"
  | "key"
  | "layers"
  | "moon"
  | "radio"
  | "refresh"
  | "search"
  | "server"
  | "shield"
  | "sun"
  | "trash";

const PATHS: Record<IconName, string> = {
  activity: "M22 12h-4l-3 9L9 3l-3 9H2",
  alert: "M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0ZM12 9v4m0 4h.01",
  check: "M20 6 9 17l-5-5",
  chevronRight: "m9 18 6-6-6-6",
  chevronDown: "m6 9 6 6 6-6",
  clock: "M12 6v6l4 2m6-2a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z",
  close: "M18 6 6 18M6 6l12 12",
  command: "M18 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3 3 3 0 0 0 3-3 3 3 0 0 0-3-3H6a3 3 0 0 0-3 3 3 3 0 0 0 3 3 3 3 0 0 0 3-3V6a3 3 0 0 0-3-3 3 3 0 0 0-3 3 3 3 0 0 0 3 3h12a3 3 0 0 0 3-3 3 3 0 0 0-3-3Z",
  database: "M12 5c4.97 0 9-1.12 9-2.5S16.97 0 12 0 3 1.12 3 2.5 7.03 5 12 5Zm9 4.5c0 1.38-4.03 2.5-9 2.5s-9-1.12-9-2.5m18 0v7c0 1.38-4.03 2.5-9 2.5s-9-1.12-9-2.5v-7m18 0V2.5M3 9.5V2.5",
  diff: "M12 3v14M5 10h14M5 21h14",
  key: "m21 2-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777Zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4",
  layers: "m12 2 10 5-10 5L2 7l10-5Zm0 10 10 5-10 5-10-5 10-5Z",
  moon: "M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z",
  radio: "M4.9 19.1C1 15.2 1 8.8 4.9 4.9m14.2 0c3.9 3.9 3.9 10.2 0 14.2M7.8 16.2a6 6 0 0 1 0-8.4m8.4 0a6 6 0 0 1 0 8.4M12 12h.01",
  refresh: "M21 12a9 9 0 1 1-2.64-6.36L21 8m0-5v5h-5",
  search: "M21 21l-4.35-4.35M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z",
  server: "M2 4h20v6H2V4Zm0 10h20v6H2v-6Zm4-7h.01M6 17h.01",
  shield: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z",
  sun: "M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10Z",
  trash: "M3 6h18m-2 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2",
};

export function Icon(props: { name: IconName; size?: number; class?: string }) {
  const size = () => props.size ?? 15;
  return (
    <svg
      width={size()}
      height={size()}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.85"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class={props.class}
      style={{ "flex-shrink": 0 }}
    >
      <path d={PATHS[props.name]} />
    </svg>
  );
}
