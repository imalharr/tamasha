import React, { useState } from 'react';
import { useApp } from '../../state/useApp';

export const LoginScreen: React.FC = () => {
  const { state, login } = useApp();
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim() || submitting) return;
    setSubmitting(true);
    await login(password);
    setSubmitting(false);
  };

  return (
    <div className="app-shell">
      <div
        className="app-container"
        style={{
          maxWidth: '400px',
          margin: '96px auto 0',
          display: 'flex',
          flexDirection: 'column',
          gap: '24px',
        }}
      >
        <div className="wordmark" style={{ fontSize: '56px' }}>
          Tamasha
        </div>

        <form
          onSubmit={(e) => void handleSubmit(e)}
          style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}
        >
          <label
            htmlFor="tamasha-password-input"
            style={{ fontSize: '12px', color: 'var(--dm)' }}
          >
            Enter booth password
          </label>
          <input
            id="tamasha-password-input"
            type="password"
            className="input-field"
            value={password}
            autoComplete="current-password"
            placeholder="Password"
            disabled={submitting}
            onChange={(e) => setPassword(e.target.value)}
          />
          <button
            type="submit"
            className="btn-primary"
            disabled={submitting || !password.trim()}
            style={{ width: '100%' }}
          >
            {submitting ? 'Unlocking...' : 'Enter booth'}
          </button>
        </form>

        {state.loginError && (
          <div role="alert" style={{ fontSize: '12px', color: 'var(--danger)' }}>
            {state.loginError}
          </div>
        )}
      </div>
    </div>
  );
};
