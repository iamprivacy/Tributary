import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import NebulaProgress from '../NebulaProgress';

describe('NebulaProgress', () => {
  test('a busy bar has no value to report', () => {
    render(<NebulaProgress variant="busy">Looking up video 3 of 5</NebulaProgress>);
    const bar = screen.getByRole('progressbar');
    expect(bar).not.toHaveAttribute('aria-valuenow');
    expect(bar).toHaveAttribute('data-variant', 'busy');
    expect(screen.getByText('Looking up video 3 of 5')).toBeInTheDocument();
  });

  test('a filling bar reports its percentage, kept between 0 and 100', () => {
    const { rerender } = render(<NebulaProgress variant="filling" value={42.6} />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '43');
    expect(screen.getByRole('progressbar').style.getPropertyValue('--p')).toBe('42.6%');
    rerender(<NebulaProgress variant="filling" value={140} />);
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');
  });

  test('a finished bar is full whatever value it was given', () => {
    render(<NebulaProgress variant="done" value={97} thin />);
    const bar = screen.getByRole('progressbar');
    expect(bar).toHaveAttribute('aria-valuenow', '100');
    expect(bar).toHaveClass('nebula-done', 'nebula-thin');
  });
});
