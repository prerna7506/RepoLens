import {
  Component,
  DestroyRef,
  PLATFORM_ID,
  computed,
  inject,
  input,
  OnInit,
  output,
  signal,
} from '@angular/core';
import { isPlatformBrowser, NgTemplateOutlet } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Citation } from '../../services/query.service';
import {
  OverviewContent,
  OverviewResponse,
  OverviewService,
  TourStop,
} from '../../services/overview.service';

const POLL_MS = 5000;

@Component({
  selector: 'app-overview',
  standalone: true,
  imports: [NgTemplateOutlet],
  templateUrl: './overview.component.html',
  styleUrl: './overview.component.css',
})
export class OverviewComponent implements OnInit {
  repoId = input.required<string>();
  repoName = input('');
  /** Short version for the chat screen: summary and "Start here" only. */
  compact = input(false);

  openSource = output<Citation>();
  startTour = output<TourStop[]>();
  askQuestion = output<string>();
  loaded = output<OverviewContent>();

  data = signal<OverviewResponse | null>(null);
  loadFailed = signal(false);
  requesting = signal(false);
  requestError = signal('');
  flowIndex = signal(0);

  overview = computed(() => this.data()?.overview ?? null);
  working = computed(() => ['pending', 'running'].includes(this.data()?.status ?? ''));
  flow = computed(() => {
    const flows = this.overview()?.flows ?? [];
    return flows[this.flowIndex()] ?? flows[0] ?? null;
  });
  techStack = computed(() => (this.overview()?.techStack ?? []).map((t) => t.name).join(', '));
  progressText = computed(() => {
    const data = this.data();
    if (data?.status === 'pending' || !data?.progress) return 'Waiting to start';
    if (data.progress.phase !== 'explore') return 'Writing the overview';
    const n = data.progress.findings;
    return `Reading the code: ${n} finding${n === 1 ? '' : 's'} so far`;
  });

  private service = inject(OverviewService);
  private destroyRef = inject(DestroyRef);
  private isBrowser = isPlatformBrowser(inject(PLATFORM_ID));
  private timer?: ReturnType<typeof setTimeout>;

  constructor() {
    this.destroyRef.onDestroy(() => clearTimeout(this.timer));
  }

  ngOnInit() {
    if (this.isBrowser) this.load();
  }

  load() {
    clearTimeout(this.timer);
    this.service
      .get(this.repoId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (res) => {
          const isNew = res.overview && res.commit !== this.data()?.commit;
          const finished = this.working() && res.status === 'completed';
          this.data.set(res);
          this.loadFailed.set(false);
          if (res.overview && (isNew || finished)) {
            this.flowIndex.set(0);
            this.loaded.emit(res.overview);
          }
          this.pollIfWorking();
        },
        error: () => {
          // Keep what is on screen if a later refresh fails.
          if (!this.data()) this.loadFailed.set(true);
          this.pollIfWorking();
        },
      });
  }

  write() {
    if (this.requesting()) return;
    this.requesting.set(true);
    this.requestError.set('');
    this.service
      .request(this.repoId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.requesting.set(false);
          this.load();
        },
        error: (err: HttpErrorResponse) => {
          this.requesting.set(false);
          this.requestError.set(err.error?.error || 'Something went wrong. Please try again.');
          this.load();
        },
      });
  }

  fileName(path: string): string {
    return path.split('/').pop() || path;
  }

  lines(c: { startLine: number; endLine: number }): string {
    return c.startLine === c.endLine ? `${c.startLine}` : `${c.startLine}-${c.endLine}`;
  }

  openStop(stop: TourStop) {
    this.openSource.emit({ ...stop, summary: stop.reason });
  }

  private pollIfWorking() {
    if (this.working()) this.timer = setTimeout(() => this.load(), POLL_MS);
  }
}
