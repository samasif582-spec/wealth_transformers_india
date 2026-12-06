import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { AutoRepliesPage, parseCommaTags } from '../routes/auto-replies/index';
import { apiClient } from '../lib/api-client';

vi.mock('../lib/api-client', () => ({
  apiClient: {
    get: vi.fn(),
    put: vi.fn(),
    post: vi.fn(),
  },
}));

const mockConfig = {
  enabled: true,
  greetingTriggers: ['hi', 'hello', 'start'],
  greetingMessage: 'Welcome to Wealth Transformers!',
  fallbackMessage: 'Please reply AGENT to connect with our desk.',
  maxUnescortedTurns: 3,
  escalationKeywords: ['COMPLAINT', 'SEBI', 'STOCK TIP'],
  escalationMessage: 'Escalating to a SEBI-registered advisor.',
  stopConfirmationMessage: 'You have been unsubscribed.',
  startConfirmationMessage: 'You are now subscribed.',
  faqRules: [
    {
      id: 'faq-1',
      title: 'Demat Account Opening',
      keywords: ['demat', 'account', 'kyc'],
      response: 'To open a Demat account, share your PAN and Aadhaar.',
      enabled: true,
    },
  ],
  version: 2,
};

describe('parseCommaTags', () => {
  it('splits, trims, deduplicates, and optionally uppercases comma-separated tags', () => {
    expect(parseCommaTags(' hi , hello, hi , , start ')).toEqual(['hi', 'hello', 'start']);
    expect(parseCommaTags('complaint, sebi , COMPLAINT ', true)).toEqual(['COMPLAINT', 'SEBI']);
  });
});

describe('AutoRepliesPage simulator & config state', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(apiClient.get).mockResolvedValue({ data: mockConfig });
  });

  it('loads auto-reply config and runs live simulator test for FAQ match', async () => {
    vi.mocked(apiClient.post).mockResolvedValueOnce({
      data: {
        matchedRule: 'FAQ: Demat Account Opening',
        escalated: false,
        replyText: 'To open a Demat account, share your PAN and Aadhaar.',
        enabled: true,
      },
    });

    render(React.createElement(AutoRepliesPage));

    await waitFor(() => {
      expect(screen.getByText('Auto-Replies & FAQs')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('tab', { name: /Live Simulator/i }));

    const msgInput = screen.getByPlaceholderText(/how to open demat account/i);
    fireEvent.change(msgInput, { target: { value: 'how to open demat account' } });
    fireEvent.click(screen.getByRole('button', { name: /Run Test/i }));

    await waitFor(() => {
      expect(apiClient.post).toHaveBeenCalledWith('/auto-replies/test', {
        message: 'how to open demat account',
        turnCount: 1,
      });
      expect(screen.getByText(/Matched Rule: FAQ: Demat Account Opening/i)).toBeInTheDocument();
      expect(screen.getByText('Auto-Replied')).toBeInTheDocument();
      expect(
        screen.getByText('To open a Demat account, share your PAN and Aadhaar.'),
      ).toBeInTheDocument();
    });
  });

  it('renders escalation badge when simulator returns escalated=true', async () => {
    vi.mocked(apiClient.post).mockResolvedValueOnce({
      data: {
        matchedRule: 'ESCALATION_KEYWORD',
        escalated: true,
        replyText: 'Escalating to a SEBI-registered advisor.',
        enabled: true,
      },
    });

    render(React.createElement(AutoRepliesPage));
    await waitFor(() => {
      expect(screen.getByText('Auto-Replies & FAQs')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('tab', { name: /Live Simulator/i }));
    const msgInput = screen.getByPlaceholderText(/how to open demat account/i);
    fireEvent.change(msgInput, { target: { value: 'give me a stock tip' } });
    fireEvent.click(screen.getByRole('button', { name: /Run Test/i }));

    await waitFor(() => {
      expect(screen.getByText('Escalated to Authority')).toBeInTheDocument();
      expect(screen.getByText('Escalating to a SEBI-registered advisor.')).toBeInTheDocument();
    });
  });

  it('tracks dirty state when toggling global status and warns in simulator tab', async () => {
    render(React.createElement(AutoRepliesPage));
    await waitFor(() => {
      expect(screen.getByText('Enabled Globally')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Enabled Globally'));
    expect(screen.getByText('Disabled Globally')).toBeInTheDocument();
    expect(screen.getByText('Unsaved Changes')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Live Simulator/i }));
    expect(screen.getByText('Save changes to test latest edits')).toBeInTheDocument();
  });
});
