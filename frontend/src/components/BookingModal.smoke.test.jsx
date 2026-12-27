import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

import BookingModal from './BookingModal';

describe('BookingModal smoke render', () => {
  beforeEach(() => {
    localStorage.clear();
    window.fetch = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
  });

  it('renders nothing when closed', () => {
    const { container } = render(<BookingModal isOpen={false} onClose={() => {}} />);
    expect(container.innerHTML).toBe('');
  });

  it('renders the booking wizard when open', () => {
    render(<BookingModal isOpen={true} onClose={() => {}} hubs={[]} currentUser={null} />);
    expect(screen.getByText('Send a Parcel')).toBeInTheDocument();
    expect(screen.getByText(/Service Type & Origin/i)).toBeInTheDocument();
  });

  it('returns focus on Escape and reopens with a named dialog', () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    const onClose = vi.fn();
    const view = render(<BookingModal isOpen onClose={onClose} />);
    const close = screen.getByRole('button', { name: 'Close booking' });
    expect(close).toHaveFocus();
    fireEvent.keyDown(close, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
    view.rerender(<BookingModal isOpen={false} onClose={onClose} />);
    expect(opener).toHaveFocus();
    view.rerender(<BookingModal isOpen onClose={onClose} />);
    expect(screen.getByRole('dialog', { name: 'Send a Parcel' })).toContainElement(document.activeElement);
    view.unmount();
    opener.remove();
  });

  it('renders the step progress labels', () => {
    render(<BookingModal isOpen={true} onClose={() => {}} hubs={[]} currentUser={null} />);
    expect(screen.getByText('Origin')).toBeInTheDocument();
    expect(screen.getByText('Destination')).toBeInTheDocument();
    expect(screen.getByText('Confirm')).toBeInTheDocument();
  });
});
