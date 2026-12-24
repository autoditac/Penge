import { useLayoutEffect, useRef } from "react";
import Box from "@mui/material/Box";
import IconButton from "@mui/material/IconButton";
import InputBase from "@mui/material/InputBase";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useTranslation } from "react-i18next";

import { ChatIcon, StopIcon } from "./ChatIcons";

export const MAX_QUESTION_LENGTH = 8_000;

type ComposerProps = {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onStop: () => void;
  readonly streaming: boolean;
  readonly canAsk: boolean;
  readonly inputRef: React.RefObject<HTMLTextAreaElement | null>;
  /** The Send or Stop button, whichever is shown. */
  readonly actionRef: React.RefObject<HTMLButtonElement | null>;
  readonly note: React.ReactNode;
};

/** On touch devices Enter inserts a newline; the send button submits. */
function enterSubmits(): boolean {
  return !(
    typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches
  );
}

/** Keyboard focus as opposed to a mouse or touch press; `:focus-visible` tracks the modality. */
export function isKeyboardFocus(element: Element): boolean {
  try {
    return element.matches(":focus-visible");
  } catch {
    return true;
  }
}

export function Composer({
  value,
  onChange,
  onSubmit,
  onStop,
  streaming,
  canAsk,
  inputRef,
  actionRef,
  note,
}: ComposerProps): React.JSX.Element {
  const { t } = useTranslation("ask");
  const canSend = canAsk && !streaming && value.trim().length > 0;
  const restoreFocusRef = useRef(false);

  // Send and Stop are different buttons, so swapping them removes the focused
  // element. Keyboard users keep their place: focus moves to the replacement
  // button, or to the message box when Send is disabled. Pointer users are left
  // alone so a touch keyboard does not pop up mid-answer.
  useLayoutEffect(() => {
    if (!restoreFocusRef.current) {
      return;
    }
    restoreFocusRef.current = false;
    const active = document.activeElement;
    if (active !== null && active !== document.body) {
      return;
    }
    const action = actionRef.current;
    if (action !== null && !action.disabled) {
      action.focus();
    } else {
      inputRef.current?.focus();
    }
  }, [streaming, inputRef, actionRef]);

  const actionFocusProps = {
    onFocus: (event: React.FocusEvent<HTMLButtonElement>) => {
      restoreFocusRef.current = isKeyboardFocus(event.currentTarget);
    },
    onBlur: (event: React.FocusEvent<HTMLButtonElement>) => {
      // A removed element blurs without a related target; moving elsewhere has one.
      if (event.relatedTarget !== null) {
        restoreFocusRef.current = false;
      }
    },
  };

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
          placeholder={t("composer.placeholder")}
          inputRef={inputRef}
          onChange={(event) => onChange(event.target.value)}
          slotProps={{
            input: { "aria-label": t("composer.label"), maxLength: MAX_QUESTION_LENGTH },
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
          <Tooltip title={t("composer.stop")} disableTouchListener>
            <IconButton
              ref={actionRef}
              {...actionFocusProps}
              aria-label={t("composer.stop")}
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
          <Tooltip title={t("composer.sendTooltip")} disableTouchListener>
            <span>
              <IconButton
                ref={actionRef}
                {...actionFocusProps}
                type="submit"
                aria-label={t("composer.send")}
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
            {t("composer.hint")}{" "}
          </Box>
        ) : null}
        {note}
      </Typography>
    </Box>
  );
}
