import React, { useState, useEffect, useCallback, useRef } from 'react';
import NebulaProgress from '../NebulaProgress';
import { supportedSitesText } from '../../../platforms'; // Tributary
import {
  TextField,
  CircularProgress,
  Tooltip,
} from '../../ui';
import { Add as AddIcon, Clear as ClearIcon } from '../../../lib/icons';
import { ClipboardPaste as PasteIcon } from 'lucide-react';
import { cleanSharedUrl } from '../../../utils/cleanSharedUrl';

// Tributary: a single pasted link from any site, cleaned of tracking tags
// before it is shown or looked up (Youtarr only took YouTube links here)
const pastedLink = (text: string): string | null => {
  const trimmed = text.trim();
  return /^\S+\.\S+$/.test(trimmed) ? cleanSharedUrl(trimmed) : null;
};

interface UrlInputProps {
  onValidate: (url: string) => Promise<boolean | void> | boolean | void;
  isValidating: boolean;
  disabled?: boolean;
}

const UrlInput: React.FC<UrlInputProps> = ({ onValidate, isValidating, disabled = false }) => {
  const [inputValue, setInputValue] = useState('');
  const debounceTimerRef = useRef<NodeJS.Timeout | null>(null);

  const runValidation = useCallback(async (url: string) => {
    try {
      const isValid = await Promise.resolve(onValidate(url));
      if (isValid) {
        setInputValue('');
      }
    } catch (error) {
      console.error('URL validation failed:', error);
    }
  }, [onValidate]);

  const handlePaste = useCallback((e: React.ClipboardEvent<HTMLDivElement>) => {
    const pastedText = pastedLink(e.clipboardData.getData('text'));
    if (pastedText) {
      e.preventDefault(); // Prevent default paste behavior to avoid duplication
      setInputValue(pastedText);

      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }

      debounceTimerRef.current = setTimeout(async () => {
        await runValidation(pastedText);
      }, 500);
    }
  }, [runValidation]);

  const handleAddClick = useCallback(async () => {
    if (inputValue.trim() && !isValidating) {
      await runValidation(inputValue.trim());
    }
  }, [inputValue, isValidating, runValidation]);

  const handleKeyPress = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !isValidating && inputValue.trim()) {
      handleAddClick();
    }
  }, [handleAddClick, isValidating, inputValue]);

  const handleClear = useCallback(() => {
    setInputValue('');
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }
  }, []);

  const handlePasteButtonClick = useCallback(async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        setInputValue(text);

        if (debounceTimerRef.current) {
          clearTimeout(debounceTimerRef.current);
        }

        debounceTimerRef.current = setTimeout(async () => {
          await runValidation(text);
        }, 500);
      }
    } catch (error) {
      console.error('Failed to read clipboard:', error);
    }
  }, [runValidation]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  return (
    <div style={{ position: 'relative' }}>
      {isValidating && (
        <NebulaProgress
          variant="busy"
          thin
          style={{
            position: 'absolute',
            top: -6,
            left: 0,
            right: 0,
            zIndex: 1,
          }}
        />
      )}
      <TextField
      fullWidth
      variant="outlined"
      placeholder={`Paste a video link (${supportedSitesText()}, or any site yt-dlp reads)`}
      value={inputValue}
      onChange={(e) => setInputValue(e.target.value)}
      onPaste={handlePaste}
      onKeyPress={handleKeyPress}
      disabled={disabled || isValidating}
      InputProps={{
        startAdornment: (
          <Tooltip title="Paste from clipboard">
            <button
              type="button"
              onClick={handlePasteButtonClick}
              aria-label="Paste from clipboard"
              style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', padding: 4, opacity: (disabled || isValidating) ? 0.5 : 1 }}
              disabled={disabled || isValidating}
            >
              <PasteIcon size={18} data-testid="ContentPasteIcon" />
            </button>
          </Tooltip>
        ),
        endAdornment: (
          <>
            {isValidating ? (
              <CircularProgress size={20} />
            ) : (
              <>
                {inputValue && (
                  <button
                    type="button"
                    onClick={handleClear}
                    aria-label="Clear"
                    style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', padding: 4, opacity: disabled ? 0.5 : 1 }}
                    disabled={disabled}
                  >
                    <ClearIcon size={18} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleAddClick}
                  aria-label="Add"
                  style={{ background: 'none', border: 'none', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', padding: 4, color: 'var(--primary)', opacity: (!inputValue.trim() || disabled) ? 0.5 : 1 }}
                  disabled={!inputValue.trim() || disabled}
                >
                  <AddIcon size={18} />
                </button>
              </>
            )}
          </>
        ),
      }}
      />
    </div>
  );
};

export default UrlInput;