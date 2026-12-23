import Box from "@mui/material/Box";
import IconButton from "@mui/material/IconButton";
import InputBase from "@mui/material/InputBase";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";

import { ChatIcon, StopIcon } from "./ChatIcons";

export const MAX_QUESTION_LENGTH = 8_000;

type ComposerProps = {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onStop: () => void;
  readonly streaming: boolean;
  readonly canAsk: boolean;
  readonly inputRef: React.Ref<HTMLTextAreaElement>;
  readonly note: string;
};

/** On touch devices Enter inserts a newline; the send button submits. */
function enterSubmits(): boolean {
  return !(
    typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches
  );
}

export function Composer({
  value,
  onChange,
  onSubmit,
  onStop,
  streaming,
  canAsk,
  inputRef,
  note,
}: ComposerProps): React.JSX.Element {
  const canSend = canAsk && !streaming && value.trim().length > 0;

  return (
    <Box
      component="form"
      onSubmit={(event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        onSubmit();
      }}
      sx={{ display: "flex", flexDirection: "column", gap: 0.75 }}
    >
      <Box
        sx={{
          display: "flex",
          alignItems: "flex-end",
          gap: 1,
          p: 1,
          pl: 1.5,
          border: "1px solid",
          borderColor: "divider",
          borderRadius: "4px",
          bgcolor: "background.paper",
          "&:focus-within": {
            borderColor: "text.primary",
            outline: "1px solid",
            outlineColor: "text.primary",
          },
        }}
      >
        <InputBase
          multiline
          minRows={1}
          maxRows={8}
          fullWidth
          value={value}
          placeholder="Ask about balances, planning, or evidence coverage"
          inputRef={inputRef}
          onChange={(event) => onChange(event.target.value)}
          slotProps={{
            input: { "aria-label": "Ask Penge", maxLength: MAX_QUESTION_LENGTH },
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) {
              return;
            }
            if (event.ctrlKey || event.metaKey || (!event.shiftKey && enterSubmits())) {
              event.preventDefault();
              onSubmit();
            }
          }}
          sx={{ py: 0.5, fontSize: "0.9375rem", lineHeight: 1.5, alignItems: "flex-start" }}
        />
        {streaming ? (
          <Tooltip title="Stop" disableTouchListener>
            <IconButton
              aria-label="Stop"
              onClick={onStop}
              sx={{
                border: "1px solid",
                borderColor: "divider",
                flexShrink: 0,
                width: 36,
                height: 36,
              }}
            >
              <StopIcon />
            </IconButton>
          </Tooltip>
        ) : (
          <Tooltip title="Send (Enter)" disableTouchListener>
            <span>
              <IconButton
                type="submit"
                aria-label="Send"
                disabled={!canSend}
                sx={{
                  flexShrink: 0,
                  width: 36,
                  height: 36,
                  bgcolor: "primary.main",
                  color: "primary.contrastText",
                  "&:hover": { bgcolor: "primary.main", opacity: 0.88 },
                  "&.Mui-disabled": {
                    bgcolor: "action.disabledBackground",
                    color: "action.disabled",
                  },
                }}
              >
                <ChatIcon name="send" />
              </IconButton>
            </span>
          </Tooltip>
        )}
      </Box>
      <Typography sx={{ color: "text.secondary", fontSize: "0.75rem", lineHeight: 1.4 }}>
        {canAsk ? (
          <Box component="span" sx={{ "@media (pointer: coarse)": { display: "none" } }}>
            Enter sends, Shift+Enter adds a line.{" "}
          </Box>
        ) : null}
        {note}
      </Typography>
    </Box>
  );
}
