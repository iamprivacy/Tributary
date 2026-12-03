import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';

jest.mock('axios', () => {
  const post = jest.fn();
  const get = jest.fn();
  const isAxiosError = jest.fn();
  return { __esModule: true, default: { post, get, isAxiosError }, post, get, isAxiosError };
});

import OidcSignIn, { oidcErrorText, readOidcHash } from '../OidcSignIn';

const axios = require('axios');

describe('readOidcHash', () => {
  test('reads a code, an error, or nothing', () => {
    expect(readOidcHash('#oidc=abc')).toEqual({ code: 'abc', error: undefined });
    expect(readOidcHash('#oidc_error=Sign%20in%20failed')).toEqual({ code: undefined, error: 'Sign in failed' });
    expect(readOidcHash('')).toEqual({ code: undefined, error: undefined });
  });
});

describe('OidcSignIn', () => {
  const onToken = jest.fn();
  const onLocalLogin = jest.fn();
  const enabled = { data: { enabled: true, providerName: 'Pocket ID', localLogin: true } };

  beforeEach(() => {
    window.history.replaceState(null, '', '/login');
    axios.get.mockResolvedValue(enabled);
  });

  test('renders nothing when the server says disabled', async () => {
    axios.get.mockResolvedValue({ data: { enabled: false, localLogin: true } });
    const { container } = render(<OidcSignIn onToken={onToken} onLocalLogin={onLocalLogin} />);
    await waitFor(() => expect(axios.get).toHaveBeenCalledWith('/auth/oidc/status'));
    expect(container).toBeEmptyDOMElement();
    expect(onLocalLogin).not.toHaveBeenCalled();
  });

  test('shows the button and reports local sign-in off', async () => {
    axios.get.mockResolvedValue({ data: { ...enabled.data, localLogin: false } });
    render(<OidcSignIn onToken={onToken} onLocalLogin={onLocalLogin} />);
    expect(await screen.findByRole('button', { name: 'Sign in with Pocket ID' })).toBeInTheDocument();
    expect(onLocalLogin).toHaveBeenCalledWith(false);
  });

  test('exchanges the code from the hash for a token', async () => {
    window.history.replaceState(null, '', '/login#oidc=abc');
    axios.post.mockResolvedValue({ data: { token: 'tok', username: 'stub' } });
    render(<OidcSignIn onToken={onToken} onLocalLogin={onLocalLogin} />);
    await waitFor(() => expect(onToken).toHaveBeenCalledWith('tok'));
    expect(axios.post).toHaveBeenCalledWith('/auth/oidc/exchange', { code: 'abc' });
    expect(window.location.hash).toBe('');
  });

  test('shows its own sentence for the error code, never the text in the link', async () => {
    window.history.replaceState(null, '', '/login#oidc_error=Sign-in%20has%20moved');
    render(<OidcSignIn onToken={onToken} onLocalLogin={onLocalLogin} />);
    expect(await screen.findByText('Sign in with Pocket ID failed; see the log')).toBeInTheDocument();
    expect(screen.queryByText(/has moved/)).not.toBeInTheDocument();
    expect(window.location.hash).toBe('');
  });

  test('names the provider in the error sentence', () => {
    expect(oidcErrorText('refused', 'Pocket ID')).toBe('The sign-in was refused by Pocket ID');
    expect(oidcErrorText('not-allowed')).toBe('Your account is not in a group allowed to use Tributary');
    expect(oidcErrorText('constructor')).toBe('Sign in with the identity provider failed; see the log');
  });
});
