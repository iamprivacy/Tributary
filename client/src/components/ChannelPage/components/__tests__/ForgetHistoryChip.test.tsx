import React from 'react';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import ForgetHistoryChip from '../ForgetHistoryChip';

describe('ForgetHistoryChip', () => {
  test('asks on the first tap and forgets on the second', async () => {
    const onForget = jest.fn().mockResolvedValue(undefined);
    const rowClick = jest.fn();
    render(
      <div onClick={rowClick}>
        <ForgetHistoryChip youtubeId="abc" onForget={onForget} />
      </div>
    );

    await userEvent.click(screen.getByRole('button', { name: /Skipped by channel downloads/ }));
    expect(onForget).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: /Confirm: forget/ }));

    expect(onForget).toHaveBeenCalledWith('abc');
    // The row underneath never sees the taps.
    expect(rowClick).not.toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: /Skipped by channel downloads/ })).toBeInTheDocument();
  });

  test('goes back to asking after a while', () => {
    jest.useFakeTimers();
    try {
      const onForget = jest.fn();
      render(<ForgetHistoryChip youtubeId="abc" onForget={onForget} />);
      act(() => { screen.getByRole('button').click(); });
      expect(screen.getByRole('button', { name: /Confirm: forget/ })).toBeInTheDocument();
      act(() => { jest.advanceTimersByTime(4000); });
      expect(screen.getByRole('button', { name: /Skipped by channel downloads/ })).toBeInTheDocument();
      expect(onForget).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
});
