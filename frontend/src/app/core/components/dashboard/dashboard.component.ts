import {
  Component,
  OnInit,
  OnDestroy,
  Inject,
  PLATFORM_ID,
  signal,
  CUSTOM_ELEMENTS_SCHEMA,
} from '@angular/core';
import { isPlatformBrowser, DatePipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { AuthService } from '../../services/auth.service';
import { RepoService, Repo } from '../../services/repo.service';
import { SearchComponent } from '../search/search.component';
import { SidebarComponent } from '../sidebar/sidebar.component';
import { QueryService } from '../../services/query.service';

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [FormsModule, SidebarComponent, SearchComponent, DatePipe],
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  templateUrl: './dashboard.component.html',
  styleUrl: './dashboard.component.css',
})
export class DashboardComponent implements OnInit, OnDestroy {
  username = '';
  repos = signal<Repo[]>([]);
  newRepoUrl = '';
  isAdding = signal(false);
  taskStatus = signal('');
  addError = signal('');
  hiddenRepoUrl = signal('');
  showConnectSection = signal(false);
  viewMode: 'grid' | 'list' = 'grid';
  stats = {
    totalIndexed: 0,
    queries: 0,
  };

  private pollInterval: any;
  private statusStartTimes = new Map<string, number>();
  private lastStatuses = new Map<string, string>();
  private progressSpeed: Record<string, number> = {
    pending: 0.2,
    queued: 0.5,
    cloning: 1.2,
    parsing: 0.8,
    embedding: 0.6,
    completed: 0,
  };

  constructor(
    private http: HttpClient,
    public auth: AuthService,
    private repoService: RepoService,
    private router: Router,
    private queryService: QueryService,
    @Inject(PLATFORM_ID) private platformId: Object,
  ) {}

  ngOnInit() {
    if (!isPlatformBrowser(this.platformId)) return;

    const token = this.auth.getAccessToken();
    if (token) {
      this.initDashboard();
    } else {
      this.auth.refresh().subscribe({
        next: () => this.initDashboard(),
        error: () => this.router.navigate(['/login']),
      });
    }
  }

  initDashboard() {
    this.auth.fetchProfile().subscribe({
      next: (user) => {
        this.username = user.username;
      },
      error: (err) => console.error('Failed to load profile:', err),
    });
    this.loadRepos();
    this.loadQueryStats();
    this.pollInterval = setInterval(() => {
      this.continueAfterGithub();
      this.loadRepos();
      this.loadQueryStats();
    }, 5000);
  }

  private continueAfterGithub() {
    const visit = this.auth.takeGithubVisit();
    if (!visit?.repoUrl) return;
    this.newRepoUrl = visit.repoUrl;
    this.showConnectSection.set(true);
    if (visit.cancelled) {
      this.addError.set('You did not finish on GitHub, so private repositories are still off.');
    } else {
      this.addRepo();
    }
  }
  loadRepos() {
    this.repoService.getRepos().subscribe({
      next: (res) => {
        this.recordStatusTimes(res.repos);
        this.repos.set(res.repos);
        this.stats.totalIndexed = res.repos.reduce(
          (sum, r) => sum + (parseInt(r.file_count as any, 10) || 0),
          0,
        );
      },
      error: (err) => console.error('Failed to load repos:', err),
    });
  }

  loadQueryStats() {
    this.queryService.getStats().subscribe({
      next: (res) => {
        this.stats.queries = res.totalQueries;
      },
      error: (err) => console.error('Failed to load query stats:', err),
    });
  }

  private recordStatusTimes(repos: Repo[]) {
    const now = Date.now();
    for (const r of repos) {
      if (!this.statusStartTimes.has(r.id) || this.lastStatuses.get(r.id) !== r.status) {
        this.statusStartTimes.set(r.id, now);
        this.lastStatuses.set(r.id, r.status);
      }
    }
  }

  addRepo() {
    const url = this.newRepoUrl.trim();
    if (!url || this.isAdding()) return;
    this.isAdding.set(true);
    this.clearAddMessages();

    this.repoService.createRepo(url).subscribe({
      next: (res) => {
        this.newRepoUrl = '';
        this.taskStatus.set(`Started indexing ${this.getRepoName(url)}.`);
        this.isAdding.set(false);
        if (res.repo) {
          this.repos.update((list) => [res.repo, ...list.filter((r) => r.id !== res.repo.id)]);
        }
        this.loadRepos();
      },
      error: (err) => {
        this.isAdding.set(false);
        this.showConnectSection.set(true); // the messages are shown there
        if (err.error?.code !== 'REPO_NOT_VISIBLE') {
          this.addError.set(err.error?.error || 'Failed to add repo');
        } else if (this.auth.currentUser()?.private_access) {
          this.addError.set(
            'RepoLens can’t find this repository. Check the link. If it belongs to an organization, its owner may need to approve RepoLens on GitHub.',
          );
        } else {
          this.hiddenRepoUrl.set(url);
        }
      },
    });
  }

  allowPrivateRepos() {
    this.auth.loginWithGithub('private', { path: '/dashboard', repoUrl: this.hiddenRepoUrl() });
  }

  clearAddMessages() {
    this.taskStatus.set('');
    this.addError.set('');
    this.hiddenRepoUrl.set('');
  }

  reindex(repoId: string) {
    this.clearAddMessages();
    this.http.post(`/api/repos/${repoId}/reindex`, {}).subscribe({
      next: () => this.loadRepos(),
      error: (err) => {
        this.showConnectSection.set(true);
        this.addError.set(err.error?.error || 'Could not re-index this repository.');
      },
    });
  }

  toggleConnect() {
    this.showConnectSection.set(!this.showConnectSection());
  }

  toggleView(mode: 'grid' | 'list') {
    this.viewMode = mode;
  }

  getRepoOwner(url: string): string {
    if (!url) return 'unknown';
    try {
      const u = new URL(url);
      return u.pathname.split('/')[1] || 'unknown';
    } catch {
      const parts = url.split('/');
      return parts[parts.length - 2] || 'unknown';
    }
  }

  getRepoName(url: string): string {
    if (!url) return 'unknown';
    try {
      const u = new URL(url);
      return u.pathname.split('/')[2] || 'unknown';
    } catch {
      const parts = url.split('/');
      return parts[parts.length - 1] || 'unknown';
    }
  }

  getStatusMeta(status: string) {
    const map: Record<string, { cls: string; label: string }> = {
      pending: { cls: 'pending', label: 'Pending' },
      queued: { cls: 'queued', label: 'Queued' },
      cloning: { cls: 'indexing', label: 'Cloning...' },
      parsing: { cls: 'indexing', label: 'Parsing AST...' },
      embedding: { cls: 'indexing', label: 'Embedding...' },
      completed: { cls: 'indexed', label: 'Indexed' },
    };
    return map[status] || { cls: status, label: status };
  }

  /* ── Progress ── */
  getProgress(status: string): number {
    const map: Record<string, number> = {
      pending: 5,
      queued: 15,
      cloning: 35,
      parsing: 60,
      embedding: 85,
      completed: 100,
    };
    return map[status] ?? 10;
  }

  getProgressLabel(status: string): string {
    const map: Record<string, string> = {
      pending: 'Waiting to start...',
      queued: 'Queued for processing...',
      cloning: 'Cloning repository...',
      parsing: 'Parsing AST...',
      embedding: 'Generating embeddings...',
    };
    return map[status] ?? status;
  }

  getAnimatedProgress(status: string, repoId: string): number {
    const base = this.getProgress(status);
    if (base >= 100) return 100;

    const started = this.statusStartTimes.get(repoId);
    if (!started) return base;

    const elapsedSec = (Date.now() - started) / 1000;
    const creep = (this.progressSpeed[status] || 0) * elapsedSec;
    const max = base + 15;
    return Math.min(Math.floor(base + creep), max, 99);
  }

  openChat(repoId: string) {
    this.router.navigate(['/chat', repoId]);
  }

  deleteRepo(repoId: string, event: Event) {
    event.stopPropagation();
    this.http.delete(`/api/repos/${repoId}`).subscribe({
      next: () => this.repos.update((list) => list.filter((r) => r.id !== repoId)),
      error: (err) => console.error('Delete failed:', err),
    });
  }
  formatCount(n: number): string {
    if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
    return n.toString();
  }

  ngOnDestroy() {
    if (this.pollInterval) clearInterval(this.pollInterval);
  }
}
