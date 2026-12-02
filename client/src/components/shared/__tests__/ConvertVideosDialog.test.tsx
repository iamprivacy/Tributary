import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ConvertVideosDialog, { ConvertCandidate, offeredResolutions, skipReason } from '../ConvertVideosDialog';

const video = (fields: Partial<ConvertCandidate> = {}): ConvertCandidate => ({
  id: 1, height: 1080, hasVideoFile: true, removed: false, busy: false, isMp4: true, ...fields,
});

function renderDialog(videos: ConvertCandidate[], defaultResolution = '720') {
  const onConvert = jest.fn();
  render(<ConvertVideosDialog open onClose={jest.fn()} videos={videos} defaultResolution={defaultResolution} onConvert={onConvert} />);
  return onConvert;
}

const radio = (name: RegExp) => screen.getByRole('radio', { name });

describe('ConvertVideosDialog', () => {
  test('offers the sizes below the video, with the default picked', () => {
    renderDialog([video()]);
    expect(screen.getAllByRole('radio').map((r) => r.getAttribute('value'))).toEqual(['720', '480', '360', 'audio']);
    expect(radio(/720p/)).toBeChecked();
    expect(screen.getByText(/720p \(HD\) \(default\)/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Convert 1 video' })).toBeEnabled();
  });

  test('a video already below the default starts on the closest smaller size', () => {
    renderDialog([video({ height: 480 })], '720');
    expect(screen.getAllByRole('radio').map((r) => r.getAttribute('value'))).toEqual(['360', 'audio']);
    expect(radio(/360p/)).toBeChecked();
  });

  test('converts to the chosen size, downloading again unless asked to convert here', async () => {
    const onConvert = renderDialog([video()]);
    await userEvent.click(radio(/480p/));
    await userEvent.click(screen.getByRole('button', { name: 'Convert 1 video' }));
    expect(onConvert).toHaveBeenLastCalledWith('480', false);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Convert here instead of downloading again' }));
    await userEvent.click(screen.getByRole('button', { name: 'Convert 1 video' }));
    expect(onConvert).toHaveBeenLastCalledWith('480', true);
  });

  test('audio only hides the convert-here choice and is always done here', async () => {
    const onConvert = renderDialog([video()]);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Convert here instead of downloading again' }));
    await userEvent.click(radio(/Audio only/));
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Convert 1 video' }));
    expect(onConvert).toHaveBeenLastCalledWith('audio', false);
  });

  test('counts and explains the videos it will skip', () => {
    renderDialog([
      video({ id: 1 }),
      video({ id: 2, height: 720 }),
      video({ id: 3, hasVideoFile: false }),
      video({ id: 4, busy: true }),
    ]);
    expect(screen.getByText('Skipped: 1 is already 720p or smaller, 1 has no video file, 1 is downloading or converting.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Convert 1 video' })).toBeEnabled();
  });

  test('nothing to convert disables the button', () => {
    renderDialog([video({ removed: true })]);
    expect(screen.getByRole('button', { name: 'Convert 0 videos' })).toBeDisabled();
  });
});

describe('offeredResolutions', () => {
  test('every size when a height is unknown, else below the tallest', () => {
    expect(offeredResolutions([video({ height: null })]).map((o) => o.value)).toEqual(['2160', '1440', '1080', '720', '480', '360']);
    expect(offeredResolutions([video({ height: 720 }), video({ height: 1440 })]).map((o) => o.value)).toEqual(['1080', '720', '480', '360']);
    // A video that cannot be converted does not widen the choice
    expect(offeredResolutions([video({ height: 720 }), video({ height: 2160, removed: true })]).map((o) => o.value)).toEqual(['480', '360']);
  });
});

describe('skipReason', () => {
  test('an MKV converts only by downloading again', () => {
    expect(skipReason(video({ isMp4: false }), '720', true)).toBe('not-mp4');
    expect(skipReason(video({ isMp4: false }), '720', false)).toBeNull();
    expect(skipReason(video({ isMp4: false }), 'audio', true)).toBeNull();
  });
});
