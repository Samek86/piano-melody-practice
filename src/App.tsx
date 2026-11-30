import { useAppStore } from './store/appStore';
import { SongSelection } from './components/SongSelection';
import { MicRequest } from './components/MicRequest';
import { PracticeScreen } from './components/PracticeScreen';
import { CompleteScreen } from './components/CompleteScreen';
import { ErrorScreen } from './components/ErrorScreen';
import { ErrorBoundary } from './components/ErrorBoundary';
import { StaffEditor } from './components/StaffEditor';
import { CalibrationScreen } from './components/CalibrationScreen';
import { leaveAdmin, useAdminRoute } from './modules/editor/adminRoute';
import './styles/app.css';

function App() {
  const admin = useAdminRoute();
  const { appState, startPractice, exitPractice, setAppState } = useAppStore();

  if (admin) {
    return (
      <div className="app">
        <StaffEditor onExit={leaveAdmin} />
      </div>
    );
  }

  return (
    <div className="app">
      {appState === 'idle' && <SongSelection />}
      {appState === 'song-selection' && <SongSelection />}
      {appState === 'calibration' && (
        <CalibrationScreen onClose={() => setAppState('song-selection')} />
      )}
      {appState === 'requesting-mic' && <MicRequest onGranted={startPractice} />}
      {(appState === 'practice' || appState === 'paused') && (
        <ErrorBoundary onReset={exitPractice}>
          <PracticeScreen />
        </ErrorBoundary>
      )}
      {appState === 'complete' && <CompleteScreen />}
      {appState === 'error' && <ErrorScreen />}
    </div>
  );
}

export default App;
