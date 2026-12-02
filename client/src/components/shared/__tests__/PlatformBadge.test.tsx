import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { PlatformIcon, PlatformAvatarBadge } from '../PlatformBadge';

describe('PlatformBadge', () => {
  test('PlatformIcon is an image named after the platform', () => {
    render(<PlatformIcon platform="rumble" />);
    expect(screen.getByRole('img', { name: 'Rumble' })).toHaveAttribute('data-platform', 'rumble');
  });

  test('PlatformIcon means YouTube without a platform', () => {
    render(<PlatformIcon platform={undefined} />);
    expect(screen.getByRole('img', { name: 'YouTube' })).toBeInTheDocument();
  });

  test('PlatformAvatarBadge renders its child beside the icon', () => {
    render(
      <PlatformAvatarBadge platform="kick">
        <span>avatar</span>
      </PlatformAvatarBadge>
    );
    expect(screen.getByText('avatar')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Kick' })).toBeInTheDocument();
  });
});
