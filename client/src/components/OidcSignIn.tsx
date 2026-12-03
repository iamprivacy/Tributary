import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { Alert, Button } from './ui';
import { serverErrorMessage } from '../utils/requestError';
import { AUTH_PRIMARY_BUTTON_STYLE } from './authSurfaceStyles';

interface OidcSignInProps {
  onToken: (token: string) => void;
  onLocalLogin: (localLogin: boolean) => void;
}

// The server sends the browser back to /login#oidc=<code> or /login#oidc_error=<code>.
// Anyone can write a link, so the page shows its own sentence per code, never the link's text.
const OIDC_ERRORS = new Map<string, (name: string) => string>([
  ['off', () => 'Sign-in with an identity provider is not set up'],
  ['refused', (name) => `The sign-in was refused by ${name}`],
  ['expired', () => 'The sign-in request is unknown or has expired'],
  ['not-allowed', () => 'Your account is not in a group allowed to use Tributary'],
]);

export const oidcErrorText = (code: string, name = 'the identity provider'): string =>
  (OIDC_ERRORS.get(code) || ((provider: string) => `Sign in with ${provider} failed; see the log`))(name);

export const readOidcHash = (hash: string): { code?: string; error?: string } => {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  return { code: params.get('oidc') || undefined, error: params.get('oidc_error') || undefined };
};

const OidcSignIn: React.FC<OidcSignInProps> = ({ onToken, onLocalLogin }) => {
  const [providerName, setProviderName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const run = async () => {
      const { code, error: hashError } = readOidcHash(window.location.hash);
      if (code || hashError) {
        window.history.replaceState(null, '', '/login');
      }
      if (code && !hashError) {
        try {
          const { data } = await axios.post('/auth/oidc/exchange', { code });
          onToken(data.token);
        } catch (err: unknown) {
          setError(serverErrorMessage(err, 'Sign-in failed. Please try again.'));
        }
      }
      let name: string | undefined;
      try {
        const { data } = await axios.get('/auth/oidc/status');
        if (data?.enabled) {
          const label: string = data.providerName || 'Pocket ID';
          name = label;
          setProviderName(label);
          onLocalLogin(data.localLogin !== false);
        }
      } catch {
        // No status means no OpenID Connect: the password form stays.
      }
      if (hashError) setError(oidcErrorText(hashError, name));
    };
    run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      {error && (
        <Alert severity="error" style={{ marginBottom: 16, borderRadius: 'var(--radius-ui)', border: '1px solid var(--destructive)' }}>
          {error}
        </Alert>
      )}
      {providerName && (
        <Button
          fullWidth
          variant="contained"
          size="large"
          style={AUTH_PRIMARY_BUTTON_STYLE}
          onClick={() => { window.location.href = '/auth/oidc/login'; }}
        >
          Sign in with {providerName}
        </Button>
      )}
    </>
  );
};

export default OidcSignIn;
