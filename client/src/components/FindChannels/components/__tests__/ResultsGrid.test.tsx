import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import ResultsGrid from '../ResultsGrid';
import { ChannelSearchResult } from '../../types';

jest.mock('../../../ui', () => ({
  ...jest.requireActual('../../../ui'),
  Skeleton: function MockSkeleton(props: { className?: string }) {
    const React = require('react');
    return React.createElement('div', { 'data-testid': 'skeleton', className: props.className });
  },
}));

const result = (overrides: Partial<ChannelSearchResult> = {}): ChannelSearchResult => ({
  channelId: 'UCa',
  name: 'Alpha',
  handle: '@alpha',
  url: 'https://www.youtube.com/channel/UCa',
  thumbnailUrl: null,
  subscriberCount: 100,
  videoCount: null,
  description: null,
  subscribed: false,
  ...overrides,
});

const baseProps = {
  results: [] as ChannelSearchResult[],
  loading: false,
  error: null as string | null,
  lastQuery: '',
  pageSize: 10 as const,
  onResultClick: jest.fn(),
  onSubscribe: jest.fn(),
  onRetry: jest.fn(),
};

describe('FindChannels ResultsGrid', () => {
  beforeEach(() => { jest.clearAllMocks(); });

  test('shows the empty state with the last query', () => {
    render(<ResultsGrid {...baseProps} lastQuery="zzz" />);
    expect(screen.getByText(/no channels found for "zzz"/i)).toBeInTheDocument();
  });

  test('shows an error with a working retry button', () => {
    render(<ResultsGrid {...baseProps} error="Search timed out" />);
    expect(screen.getByText('Search timed out')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(baseProps.onRetry).toHaveBeenCalledTimes(1);
  });

  test('renders a card per result and forwards clicks', () => {
    const results = [result(), result({ channelId: 'UCb', name: 'Beta' })];
    render(<ResultsGrid {...baseProps} results={results} />);

    expect(screen.getByText('Alpha')).toBeInTheDocument();
    expect(screen.getByText('Beta')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /view beta/i }));
    expect(baseProps.onResultClick).toHaveBeenCalledWith(results[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Subscribe Alpha' }));
    expect(baseProps.onSubscribe).toHaveBeenCalledWith(results[0]);
  });

  test('renders 3 skeletons per placeholder cell, pageSize cells, while loading', () => {
    render(<ResultsGrid {...baseProps} loading pageSize={10} />);
    expect(screen.getAllByTestId('skeleton')).toHaveLength(30);
    expect(screen.queryByText(/no channels found/i)).not.toBeInTheDocument();
  });
});
