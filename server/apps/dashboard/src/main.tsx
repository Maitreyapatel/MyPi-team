// MyPi Team Server. Copyright (c) 2026 the Licensor named in LICENSE.
// SPDX-License-Identifier: BUSL-1.1
import { createRoot } from 'react-dom/client';
import { watchTheme } from '../../../vendor/mypi-client/apps/web/src/theme/theme.js';
// The client's theme, light and dark, copied into vendor/ (its fonts come along as files).
import '../../../vendor/mypi-client/apps/web/src/theme/tokens.css';
import '../../../vendor/mypi-client/apps/web/src/theme/base.css';
import '../../../vendor/mypi-client/apps/web/src/theme/components.css';
// The client's shell (the rail, the page, the bar on a phone) and its Today.
import '../../../vendor/mypi-client/apps/web/src/shell/shell.css';
import '../../../vendor/mypi-client/apps/web/src/today/today.css';
// Work's rows and filters, and a project's page, as on the client (work.css needs today.css).
import '../../../vendor/mypi-client/apps/web/src/work/work.css';
import '../../../vendor/mypi-client/apps/web/src/project/project.css';
// People, a person, a thread and Your MyPi (0.35).
import '../../../vendor/mypi-client/apps/web/src/people/people.css';
// A team's board and a goal's page (0.36).
import '../../../vendor/mypi-client/apps/web/src/board/board.css';
// Agents: your experts of all your computers (0.39).
import '../../../vendor/mypi-client/apps/web/src/agents/agents.css';
import './layout.css';
import './pages.css';
// A team's results (0.37), on paper too.
import './results/results.css';
import { App } from './App.js';

// A theme chosen on Account, here or in another tab, applies at once.
watchTheme();
createRoot(document.getElementById('root')!).render(<App />);
