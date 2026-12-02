import React from 'react';
import { AppProvider } from './state/AppContext';
import { useApp } from './state/useApp';
import { LibraryScreen } from './ui/library/LibraryScreen';
import { LiveScreen } from './ui/live/LiveScreen';
import { SetScreen } from './ui/set/SetScreen';
import { CueEditorModal } from './ui/shared/CueEditorModal';
import { LibraryErrorScreen } from './ui/shared/LibraryErrorScreen';
import { LoginScreen } from './ui/shared/LoginScreen';
import { TransitionsScreen } from './ui/transitions/TransitionsScreen';
import { WizardScreen } from './ui/wizard/WizardScreen';

const AppRouter: React.FC = () => {
  const { state, logout } = useApp();

  if (state.authStatus === 'checking') {
    return (
      <div className="app-shell">
        <div className="app-container">
          <div className="wordmark">Tamasha</div>
          <p style={{ marginTop: '32px', color: 'var(--dm)' }}>Checking session...</p>
        </div>
      </div>
    );
  }

  if (state.authStatus === 'unauthenticated') {
    return <LoginScreen />;
  }

  if (state.libraryLoading) {
    return (
      <div className="app-shell">
        <div className="app-container">
          <div className="wordmark">Tamasha</div>
          <p style={{ marginTop: '32px', color: 'var(--dm)' }}>Loading library...</p>
        </div>
      </div>
    );
  }

  if (state.libraryError && !state.library) {
    return <LibraryErrorScreen errorMessage={state.libraryError} />;
  }

  return (
    <div className="app-shell">
      <div className="app-container">
        {state.route === '#/' && <WizardScreen />}
        {state.route === '#/set' && <SetScreen />}
        {state.route === '#/live' && <LiveScreen />}
        {state.route === '#/transitions' && <TransitionsScreen />}
        {state.route === '#/library' && <LibraryScreen />}

        <footer
          style={{
            marginTop: '64px',
            paddingTop: '18px',
            borderTop: '1px solid var(--ln)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
            flexWrap: 'wrap',
            fontSize: '11px',
            color: 'var(--dm)',
          }}
        >
          <span>Tamasha party booth</span>
          <button
            type="button"
            className="btn-outline"
            style={{ padding: '6px 12px', fontSize: '11px' }}
            onClick={() => void logout()}
          >
            Log out
          </button>
        </footer>
      </div>
      <CueEditorModal />
    </div>
  );
};

export function App(): React.ReactElement {
  return (
    <AppProvider>
      <AppRouter />
    </AppProvider>
  );
}

export default App;
