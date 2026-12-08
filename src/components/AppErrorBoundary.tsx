import { Component, type ErrorInfo, type ReactNode } from 'react';
import { isDesktop } from '../lib/desktop';
import { allowDesktopCloseAfterCrash } from '../lib/crashExit';

type Props = { children: ReactNode; scope?: string; onReset?: () => void };
type State = { failed: boolean };

export class AppErrorBoundary extends Component<Props, State> {
  state: State = { failed: false };
  private stopCloseListener: (() => void) | null = null;

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error(`Office 23 stopped in ${this.props.scope ?? 'app'}:`, error, info.componentStack);
    if (!this.props.onReset && isDesktop() && !this.stopCloseListener) this.stopCloseListener = allowDesktopCloseAfterCrash();
  }

  componentWillUnmount() {
    this.stopCloseListener?.();
    this.stopCloseListener = null;
  }

  private retry = () => {
    this.stopCloseListener?.();
    this.stopCloseListener = null;
    this.props.onReset?.();
    this.setState({ failed: false });
  };

  render() {
    if (!this.state.failed) return this.props.children;
    const scoped = Boolean(this.props.onReset);
    return (
      <div className="app-crash" role="alert">
        <div className="app-crash-card">
          <h1>{scoped ? 'Tài liệu này gặp lỗi khi hiển thị' : 'Office 23 gặp lỗi và phải dừng màn hình này'}</h1>
          <p>Nội dung đã lưu trước đó vẫn còn nguyên. Hãy tải lại để tiếp tục làm việc.</p>
          <div className="app-crash-actions">
            {scoped && <button className="btn" type="button" onClick={this.retry}>Quay lại danh sách tài liệu</button>}
            <button className="btn btn-primary" type="button" onClick={() => window.location.reload()}>Tải lại</button>
          </div>
        </div>
      </div>
    );
  }
}
