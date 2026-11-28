import React, { useEffect, useRef } from "react";
const paths = {
  draw: "M3 21l4-1L20 7l-3-3L4 17z M14 7l3 3",
  play: "M7 4l13 8-13 8z",
  game: "M4 19h16M6 16h12l-1-7-3 3-2-7-3 7-3-3z",
  bot: "M4 8h16v11H4z M12 5v3 M8 12v2 M16 12v2 M9 17h6",
  local:
    "M3 20v-2a4 4 0 018 0v2m2 0v-2a4 4 0 018 0v2 M10 8a3 3 0 11-6 0 3 3 0 016 0m10 0a3 3 0 11-6 0 3 3 0 016 0",
  online:
    "M3 12h18 M12 3a9 9 0 100 18 9 9 0 000-18z M12 3c-5 5-5 13 0 18 5-5 5-13 0-18z",
  clock: "M12 3a9 9 0 100 18 9 9 0 000-18z M12 7v5l4 2",
  flip: "M3 8h16l-3-3 M21 16H5l3 3",
  moves: "M8 6h13 M8 12h10 M8 18h13 M3 6h1 M3 12h1 M3 18h1",
  archive: "M4 8h16v12H4z M3 4h18v4H3z M9 12h6",
  volume: "M3 9h4l5-4v14l-5-4H3z M16 8q5 4 0 8 M19 5q8 7 0 14",
  mute: "M3 9h4l5-4v14l-5-4H3z M16 9l6 6 M22 9l-6 6",
  help: "M12 3a9 9 0 100 18 9 9 0 000-18z M9.5 9a2.5 2.5 0 115 0c0 2-2.5 2-2.5 5 M12 17h.01",
  bulb: "M9 17h6 M10 20h4 M8 14c-4-4-1-10 4-10s8 6 4 10l-1 2H9z",
  x: "M6 6l12 12M18 6L6 18",
  clip: "M8 7h12v14H8z M5 17H3V3h12v2",
  download: "M12 3v12l5-5m-5 5l-5-5 M4 16v5h16v-5",
  flag: "M5 21V4c5-3 8 3 14 0v9c-6 3-9-3-14 0",
  prev: "M15 5l-7 7 7 7",
  next: "M9 5l7 7-7 7",
  pawn: "M8 19h8 M6 21h12 M9 17l2-6a4 4 0 112 0l2 6z",
  reset: "M4 10a8 8 0 111 8 M4 4v6h6",
  check: "M4 12l5 5L20 6",
  gear: "M12 9a3 3 0 100 6 3 3 0 000-6z M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z",
  first: "M17 5l-7 7 7 7 M7 5v14",
  last: "M7 5l7 7-7 7 M17 5v14",
  undo: "M9 14L4 9l5-5 M4 9h11a5 5 0 010 10h-3",
  link: "M10 14l4-4 M8 16l-1 1a3 3 0 11-4-4l5-5a3 3 0 014 0 M16 8l1-1a3 3 0 114 4l-5 5a3 3 0 01-4 0",
};
export function Icon({ name, size = 18 }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
export function IconButton({ icon, label, ...props }) {
  return (
    <button
      type="button"
      className="icon-button"
      title={label}
      aria-label={label}
      {...props}
    >
      <Icon name={icon} />
    </button>
  );
}
export function Modal({ title, close, children, wide = false }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={wide ? "wide" : ""}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="dialog-body">
        <header>
          <h2>{title}</h2>
          <IconButton icon="x" label="Close" onClick={close} />
        </header>
        {children}
      </div>
    </dialog>
  );
}
