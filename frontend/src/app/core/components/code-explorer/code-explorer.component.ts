import { Component, OnInit, Inject, PLATFORM_ID, ChangeDetectorRef, ElementRef, ViewChild } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, RouterModule } from '@angular/router';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { RepoService } from '../../services/repo.service';
import { QueryService, Citation } from '../../services/query.service';
import { OverviewContent, TourStop } from '../../services/overview.service';
import { OverviewComponent } from '../overview/overview.component';
import { highlightLines } from '../../utils/highlight';
import { FileTreeComponent } from '../file-tree/file-tree.component';
import { SidebarComponent } from '../sidebar/sidebar.component';
import { SearchComponent } from '../search/search.component';
import { Router } from '@angular/router';

interface ActiveUser {
  userId: string;
  username: string;
  currentFile?: string;
}

interface OpenTab {
  path: string;
  name: string;
  lines: SafeHtml[];
  language: string;
  loading: boolean;
  error?: string;
}

@Component({
  selector: 'app-code-explorer',
  standalone: true,
  imports: [CommonModule, RouterModule, FileTreeComponent, SidebarComponent, SearchComponent, OverviewComponent],
  templateUrl: './code-explorer.component.html',
  styleUrls: ['./code-explorer.component.css'],
})
export class CodeExplorerComponent implements OnInit {
  repoId = '';
  repoName = '';
  repoOwner = '';
  branch = 'main';

  openTabs: OpenTab[] = [];
  activeTabIndex = -1; // -1 is the Overview tab
  activeTabPath: string | null = null;

  activeUsers: ActiveUser[] = [];

  highlightRange: { start: number; end: number } | null = null;
  tour: { stops: TourStop[]; index: number } | null = null;

  @ViewChild('codeScroll') codeScrollRef?: ElementRef<HTMLDivElement>;

  constructor(
    private route: ActivatedRoute,
    private repoService: RepoService,
    private queryService: QueryService,
    private sanitizer: DomSanitizer,
    private router: Router,
    private cdr: ChangeDetectorRef,
    @Inject(PLATFORM_ID) private platformId: Object,
  ) {}

  ngOnInit() {
    this.repoId = this.route.snapshot.paramMap.get('id') || '';
    if (!isPlatformBrowser(this.platformId)) return;

    this.repoService.getRepo(this.repoId).subscribe({
      next: ({ repo }) => {
        const { owner, name } = this.parseUrl(repo.github_url);
        this.repoOwner = owner;
        this.repoName = name;
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error('Failed to load repo metadata:', err);
      },
    });
  }

  onFileSelected(path: string) {
    this.highlightRange = null;
    const existingIndex = this.openTabs.findIndex((t) => t.path === path);
    if (existingIndex >= 0) {
      this.activeTabIndex = existingIndex;
      this.activeTabPath = path;
      return;
    }

    const tab: OpenTab = {
      path,
      name: path.split('/').pop() || path,
      lines: [],
      language: this.guessLanguage(path),
      loading: true,
    };

    this.openTabs.push(tab);
    this.activeTabIndex = this.openTabs.length - 1;
    this.activeTabPath = path;

    this.queryService.getFileContent(this.repoId, path).subscribe({
      next: (res: any) => {
        tab.lines = this.highlightCode(res.content, path);
        tab.loading = false;
        this.cdr.detectChanges();
        this.scrollToHighlight();
      },
      error: (err: any) => {
        tab.error = 'Could not load file content.';
        tab.loading = false;
        console.error('getFileContent error:', err);
        this.cdr.detectChanges();
      },
    });
  }

  /* ── Overview and guided tour ── */

  openCitation(citation: Pick<Citation, 'file' | 'startLine' | 'endLine'>) {
    this.onFileSelected(citation.file);
    this.highlightRange = { start: citation.startLine, end: citation.endLine };
    this.cdr.detectChanges();
    this.scrollToHighlight();
  }

  onOverviewLoaded(overview: OverviewContent) {
    // The chat screen links here with ?tour=1.
    if (this.route.snapshot.queryParamMap.get('tour') && !this.tour && overview.startHere.length) {
      this.startTour(overview.startHere);
      this.router.navigate([], { queryParams: {}, replaceUrl: true });
    }
  }

  startTour(stops: TourStop[]) {
    this.tour = { stops, index: 0 };
    this.openCitation(stops[0]);
  }

  goToStop(index: number) {
    if (!this.tour?.stops[index]) return;
    this.tour.index = index;
    this.openCitation(this.tour.stops[index]);
  }

  endTour() {
    this.tour = null;
    this.selectTab(-1);
  }

  askQuestion(question: string) {
    this.router.navigate(['/chat', this.repoId], { state: { question } });
  }

  isHighlighted(lineNumber: number): boolean {
    const range = this.highlightRange;
    return !!range && lineNumber >= range.start && lineNumber <= range.end;
  }

  private scrollToHighlight() {
    if (!this.highlightRange) return;
    const line = this.codeScrollRef?.nativeElement.querySelector(
      `[data-line="${this.highlightRange.start}"]`,
    );
    line?.scrollIntoView({ block: 'start' });
  }

  selectTab(index: number) {
    this.highlightRange = null;
    this.activeTabIndex = index;
    this.activeTabPath = this.openTabs[index]?.path || null;
  }

  closeTab(index: number, event: Event) {
    event.stopPropagation();
    this.openTabs.splice(index, 1);
    // With no files left this becomes -1, which is the Overview tab.
    if (index < this.activeTabIndex || this.activeTabIndex >= this.openTabs.length) {
      this.activeTabIndex--;
    }
    this.highlightRange = null;
    this.activeTabPath = this.openTabs[this.activeTabIndex]?.path || null;
  }

  get activeTab(): OpenTab | undefined {
    return this.openTabs[this.activeTabIndex];
  }

  get activeFileViewers(): ActiveUser[] {
    const path = this.activeTab?.path;
    if (!path) return [];
    return this.activeUsers.filter((u) => u.currentFile === path);
  }

  fileName(path: string): string {
    const parts = path.split('/');
    return parts[parts.length - 1] || path;
  }

  breadcrumb(path: string): string[] {
    return path.split('/').filter(Boolean);
  }

  private parseUrl(url: string) {
    try {
      const u = new URL(url);
      const parts = u.pathname.split('/').filter(Boolean);
      return { owner: parts[0] || 'unknown', name: parts[1]?.replace(/\.git$/, '') || 'unknown' };
    } catch {
      return { owner: 'unknown', name: 'unknown' };
    }
  }

  private guessLanguage(path: string): string {
    const ext = path.split('.').pop() || '';
    const map: Record<string, string> = {
      ts: 'TypeScript',
      tsx: 'TypeScript',
      js: 'JavaScript',
      jsx: 'JavaScript',
      py: 'Python',
      json: 'JSON',
      md: 'Markdown',
      css: 'CSS',
      html: 'HTML',
    };
    return map[ext] || 'Plain Text';
  }

  private highlightCode(code: string, path: string): SafeHtml[] {
    return highlightLines(code, path).map((line) => this.sanitizer.bypassSecurityTrustHtml(line));
  }

  openChat(repoId: string) {
    this.router.navigate(['/chat', repoId]);
  }
}