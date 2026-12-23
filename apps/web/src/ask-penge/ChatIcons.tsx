import SvgIcon from "@mui/material/SvgIcon";
import type { SvgIconProps } from "@mui/material/SvgIcon";

/** Chat-only line icons; they match the stroke style of the shared `LineIcon` set. */
const paths = {
  send: "M12 19V5m-6 6 6-6 6 6",
  copy: "M9 9h11v11H9zM5 15V4h11",
  check: "M5 12.5 9.5 17 19 7.5",
} as const;

export function ChatIcon({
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

export function StopIcon(props: SvgIconProps): React.JSX.Element {
  return (
    <SvgIcon fontSize="small" {...props}>
      <rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" />
    </SvgIcon>
  );
}
