import SvgIcon from "@mui/material/SvgIcon";
import type { SvgIconProps } from "@mui/material/SvgIcon";

const paths = {
  overview: "M3 4h7v9H3zM14 4h7v5h-7zM3 17h7v3H3zM14 13h7v7h-7z",
  performance: "M3 18l6-7 4 3 8-10M15 4h6v6",
  spending: "M4 5h16v15l-4-2-4 2-4-2-4 2zM8 9h8m-8 4h5",
  wrapped:
    "M12 3l2.2 5.3L20 10.5l-5.8 2.2L12 18l-2.2-5.3L4 10.5l5.8-2.2zM18.5 3.5l.8 1.7 1.7.8-1.7.8-.8 1.7-.8-1.7-1.7-.8 1.7-.8z",
  ask: "M4 5h16v11H9l-5 4V5zM8 9h8m-8 4h5",
  more: "M3 6h18M3 12h18M3 18h18",
  settings: "M4 21v-7m0-4V3m8 18v-9m0-4V3m8 18v-5m0-4V3M1 14h6m2-6h6m2 8h6",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0zM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5",
  moon: "M20.5 14a9 9 0 0 1-10.5-11A9 9 0 1 0 20.5 14Z",
  refresh: "M20 4v6h-6M20 10a8.3 8.3 0 1 0-.6 6",
  down: "M6 9l6 6 6-6",
  right: "M9 6l6 6-6 6",
  chevron: "M9 6l6 6-6 6",
  external: "M10 5H4v15h15v-6M11 13l9-9m-7 0h7v7",
  add: "M5 12h14M12 5v14",
  edit: "M4 16 16 4l4 4L8 20H4zm9-9 4 4",
  move: "M3 6h6l2 3h10v11H3zM8 14h8m-3-3 3 3-3 3",
  archive: "M3 4h18v4H3zM5 8v12h14V8M10 12h4",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0zM15 15l6 6",
  income: "M12 20V4m-6 6 6-6 6 6",
  expense: "M12 4v16m-6-6 6 6 6-6",
  close: "M18 6 6 18M6 6l12 12",
  wallet:
    "M20 9V6H5a2 2 0 0 1 0-4h12v4M3 4v14a2 2 0 0 0 2 2h15v-4M21 10h-5a3 3 0 0 0 0 6h5zM16 13h.2",
  warning: "M12 3 2 20h20zM12 9v5m0 3v.1",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 11v5m0-9v.1",
  error: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 8v5m0 3v.1",
  success: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM8 12l3 3 5-6",
} as const;

export function LineIcon({
  name,
  ...props
}: SvgIconProps & { readonly name: keyof typeof paths }): React.JSX.Element {
  return (
    <SvgIcon fontSize="small" {...props}>
      <path
        d={paths[name]}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </SvgIcon>
  );
}

export const alertIcons = {
  info: <LineIcon name="info" />,
  error: <LineIcon name="error" />,
  warning: <LineIcon name="warning" />,
  success: <LineIcon name="success" />,
};
