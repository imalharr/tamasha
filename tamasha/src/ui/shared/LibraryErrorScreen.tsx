import React, { useRef, useState } from 'react';
import { useApp } from '../../state/useApp';

export const LibraryErrorScreen: React.FC<{ errorMessage: string }> = ({
  errorMessage,
}) => {
  const { loadLibraryFromFile } = useApp();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadError(null);
    try {
      await loadLibraryFromFile(file);
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : 'Selected file is not a valid library.json.'
      );
    }
  };

  return (
    <div className="app-shell">
      <div className="app-container" style={{ maxWidth: '720px', paddingTop: '48px' }}>
        <div className="wordmark">Tamasha</div>
        <h1
          style={{
            fontFamily: 'var(--font-display)',
            fontSize: '56px',
            fontWeight: 400,
            margin: '32px 0 12px',
            lineHeight: 1,
          }}
        >
          Library file missing or malformed
        </h1>
        <p style={{ color: 'var(--dm)', fontSize: '13px', lineHeight: 1.6 }}>
          Tamasha could not load or validate <code>/library.json</code>. Check the error details
          below or load a valid <code>library.json</code> directly from disk (it will be saved in
          IndexedDB for offline and future sessions).
        </p>

        <div
          style={{
            background: 'var(--in)',
            border: '1px solid var(--danger)',
            padding: '16px',
            marginTop: '20px',
            fontSize: '12px',
            color: 'var(--tx)',
          }}
        >
          <strong>Validation error:</strong> {errorMessage}
        </div>

        {uploadError && (
          <div
            style={{
              background: 'var(--in)',
              border: '1px solid var(--danger)',
              padding: '12px 16px',
              marginTop: '12px',
              fontSize: '12px',
              color: 'var(--danger)',
            }}
          >
            {uploadError}
          </div>
        )}

        <div style={{ marginTop: '28px' }}>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            style={{ display: 'none' }}
            onChange={(e) => void handleFileChange(e)}
          />
          <button
            type="button"
            className="btn-primary"
            onClick={() => fileInputRef.current?.click()}
          >
            Load library.json from disk
          </button>
        </div>
      </div>
    </div>
  );
};
