import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import {
  BUY_ME_A_COFFEE_URL,
  GITHUB_SPONSORS_URL,
  PATREON_URL,
  SupportLinkButtons,
  YoutarrCredit,
} from '../SupportLinkButtons';

describe('SupportLinkButtons', () => {
  test('links to Buy Me a Coffee in a new tab and nothing else', () => {
    render(<SupportLinkButtons />);

    const link = screen.getByRole('link', { name: /buy me a coffee/i });
    expect(link).toHaveAttribute('href', BUY_ME_A_COFFEE_URL);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getAllByRole('link')).toHaveLength(1);
  });

  test('reports a click on the link', async () => {
    const onLinkClick = jest.fn();
    const user = userEvent.setup();
    render(<SupportLinkButtons onLinkClick={onLinkClick} />);

    await user.click(screen.getByRole('link', { name: /buy me a coffee/i }));

    expect(onLinkClick).toHaveBeenCalledTimes(1);
  });
});

describe('YoutarrCredit', () => {
  test('credits Youtarr with its author\'s two links in new tabs', () => {
    render(<YoutarrCredit />);

    expect(screen.getByText(/built on youtarr/i)).toBeInTheDocument();
    for (const [name, href] of [[/github sponsors/i, GITHUB_SPONSORS_URL], [/patreon/i, PATREON_URL]] as const) {
      const link = screen.getByRole('link', { name });
      expect(link).toHaveAttribute('href', href);
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
  });
});
