import React from 'react';
import { useApp, type RoutePath } from '../../state/useApp';

export const TopHeader: React.FC<{
  rightSlot?: React.ReactNode;
}> = ({ rightSlot }) => {
  const { state, navigate, endSetAndReset } = useApp();

  const navItems: Array<{ label: string; route: RoutePath }> = [
    { label: 'Wizard', route: '#/' },
    { label: 'Set', route: '#/set' },
    { label: 'Decks', route: '#/live' },
    { label: 'Transitions', route: '#/transitions' },
    { label: 'Library', route: '#/library' },
  ];

  return (
    <header className="top-bar">
      <a
        href="#/"
        onClick={(e) => {
          e.preventDefault();
          navigate('#/');
        }}
        className="wordmark"
      >
        Tamasha
      </a>

      <nav className="top-nav" aria-label="Main navigation">
        {navItems.map((item) => (
          <button
            key={item.route}
            type="button"
            className={`top-nav-link ${state.route === item.route ? 'active' : ''}`}
            onClick={() => navigate(item.route)}
          >
            {item.label}
          </button>
        ))}
      </nav>

      {rightSlot !== undefined ? (
        rightSlot
      ) : (
        <button
          type="button"
          className="btn-outline"
          onClick={endSetAndReset}
        >
          End set
        </button>
      )}
    </header>
  );
};
