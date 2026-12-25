import { useEffect } from 'react';
import { allowDesktopCloseAfterCrash } from '../lib/crashExit';

export function LibraryError() {
  useEffect(() => allowDesktopCloseAfterCrash(), []);
  return (
    <div className="app-crash" role="alert">
      <div className="app-crash-card">
        <h1>Chưa mở được kho tài liệu trên máy</h1>
        <p>Tài liệu của bạn vẫn còn nguyên. Hãy thử lại; nếu vẫn chưa được, hãy đóng hẳn Office 23 rồi mở lại.</p>
        <div className="app-crash-actions">
          <button className="btn btn-primary" type="button" onClick={() => window.location.reload()}>Thử lại</button>
        </div>
      </div>
    </div>
  );
}
