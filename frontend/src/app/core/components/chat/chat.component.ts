import {
  Component,
  OnInit,
  OnDestroy,
  Inject,
  PLATFORM_ID,
  ElementRef,
  ViewChild,
  HostListener,
  ChangeDetectorRef,
} from '@angular/core';
import { DatePipe, DecimalPipe, isPlatformBrowser } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { Subscription } from 'rxjs';
import { QueryService, Citation, TokenUsage, Verification } from '../../services/query.service';
import { SocketService } from '../../services/socket.service';
import { RepoService, Repo } from '../../services/repo.service';
import { OverviewContent } from '../../services/overview.service';
import { OverviewComponent } from '../overview/overview.component';
import { highlightLines } from '../../utils/highlight';
import { FileTreeComponent } from '../file-tree/file-tree.component';
import { QueryHistoryComponent } from '../query-history/query-history.component';
import { FormatMessagePipe } from '../../pipe/format-message-pipe';

interface Message {
  role: 'user' | 'assistant' | 'shared';
  content: string;
  citations?: Citation[];
  id?: string;
  verification?: Verification | null;
  verifying?: boolean;
  verifyError?: string;
  loading?: boolean;
  username?: string;
  timestamp?: string;
}

interface ActiveUser {
  userId: string;
  username: string;
  currentFile?: string;
}

interface FileTab {
  path: string;
  lines: SafeHtml[];
  loading: boolean;
  error?: string;
}

@Component({
  selector: 'app-chat',
  standalone: true,
  imports: [
    FormsModule,
    FileTreeComponent,
    QueryHistoryComponent,
    FormatMessagePipe,
    OverviewComponent,
    DatePipe,
    DecimalPipe,
  ],
  templateUrl: './chat.component.html',
  styleUrl: './chat.component.css',
})
export class ChatComponent implements OnInit, OnDestroy {
  repoId = '';
  repoUrl = '';
  repoFileCount: number | string = '—';
  question = '';
  messages: Message[] = [];
  isLoading = false;
  activeUsers: ActiveUser[] = [];
  selectedFile = '';
  usage: TokenUsage | null = null;
  activeDrawer: 'files' | 'history' | null = null;

  openTabs: FileTab[] = [];
  activeTabIndex = -1; // -1 is the Overview tab
  suggestions = [
    'How does routing work?',
    'What middleware is used?',
    'How is error handling done?',
  ];
  highlightRange: { start: number; end: number } | null = null;

  @ViewChild('codeScroll') codeScrollRef?: ElementRef<HTMLDivElement>;
  @ViewChild('resizer') resizerRef!: ElementRef<HTMLDivElement>;
  private isResizing = false;
  private answer?: Subscription;

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private queryService: QueryService,
    private socketService: SocketService,
    private repoService: RepoService,
    private sanitizer: DomSanitizer,
    private cdr: ChangeDetectorRef,
    @Inject(PLATFORM_ID) private platformId: Object,
  ) {}

  ngOnInit() {
    this.repoId = this.route.snapshot.paramMap.get('repoId') || '';
    this.loadRepoMeta();

    if (isPlatformBrowser(this.platformId)) {
      this.loadUsage();
      this.socketService.connect();
      this.socketService.joinRepo(this.repoId);
      this.setupSocketListeners();

      // A question clicked on the repo page. Cleared so a reload doesn't ask again.
      const { question, ...state } = history.state ?? {};
      if (typeof question === 'string') {
        history.replaceState(state, '');
        this.askSuggestion(question);
      }
    }
  }
  private loadUsage() {
    this.queryService.getUsage().subscribe({
      next: (usage) => {
        this.usage = usage;
        this.cdr.detectChanges();
      },
      error: () => {},
    });
  }

  verify(msg: Message) {
    if (!msg.id || msg.verifying) return;
    msg.verifying = true;
    msg.verifyError = '';
    this.queryService.verify(msg.id).subscribe({
      next: (result) => {
        msg.verification = result;
        msg.verifying = false;
        this.loadUsage();
        this.cdr.detectChanges();
      },
      error: (err) => {
        msg.verifyError = err.error?.error || 'Could not check this answer. Please try again.';
        msg.verifying = false;
        this.cdr.detectChanges();
      },
    });
  }
  private loadRepoMeta() {
    this.repoService.getRepo(this.repoId).subscribe({
      next: ({ repo }) => {
        this.repoUrl = repo.github_url;
        this.repoFileCount = repo.file_count || '—';
        this.cdr.detectChanges();
      },
      error: () => {},
    });
  }

  get repoLabel(): string {
    if (!this.repoUrl) return this.repoId;
    try {
      const u = new URL(this.repoUrl);
      const [, owner, name] = u.pathname.split('/');
      return owner && name ? `${owner}/${name.replace(/\.git$/, '')}` : this.repoUrl;
    } catch {
      return this.repoUrl;
    }
  }

  setupSocketListeners() {
    this.socketService.onUserJoined((data: ActiveUser) => {
      this.activeUsers.push(data);
      this.cdr.detectChanges();
    });

    this.socketService.onUserLeft((data: { userId: string }) => {
      this.activeUsers = this.activeUsers.filter((u) => u.userId !== data.userId);
      this.cdr.detectChanges();
    });

    this.socketService.onFileCursor((data: { userId: string; username: string; path: string }) => {
      const user = this.activeUsers.find((u) => u.userId === data.userId);
      if (user) user.currentFile = data.path;
      this.cdr.detectChanges();
    });

    this.socketService.onQueryShared((data) => {
      this.messages.push({
        role: 'shared',
        content: data.answer,
        citations: data.citations,
        username: data.username,
        timestamp: data.timestamp,
      });
      this.scrollToBottom();
      this.cdr.detectChanges();
    });
  }

  ask() {
    if (!this.question.trim() || this.isLoading) return;

    const question = this.question.trim();
    const previousIds = this.messages.flatMap((m) => (m.role === 'assistant' && m.id ? [m.id] : []));
    const reply: Message = { role: 'assistant', content: '', loading: true };
    this.question = '';
    this.isLoading = true;
    this.messages.push({ role: 'user', content: question }, reply);
    this.cdr.detectChanges();
    this.scrollToBottom();

    this.answer = this.queryService.ask(question, this.repoId, previousIds.slice(-3)).subscribe({
      next: ({ text, done, error }) => {
        if (text) this.showMore(reply, text);
        if (error) this.failReply(reply, error);
        if (done) {
          reply.id = done.id;
          reply.content = done.answer;
          reply.citations = done.citations;
          this.finishReply(reply);
          this.socketService.emitNewQuery({
            question,
            answer: done.answer,
            citations: done.citations,
          });
        }
      },
      error: (err) =>
        this.failReply(reply, err.error?.error || 'Something went wrong. Please try again.'),
      complete: () => {
        if (this.isLoading) this.failReply(reply, 'The answer stopped early. Please try again.');
      },
    });
  }

  private showMore(reply: Message, text: string) {
    const follow = this.isAtBottom();
    reply.loading = false;
    reply.content += text;
    this.cdr.detectChanges();
    if (follow) this.scrollToBottom(0);
  }

  private failReply(reply: Message, error: string) {
    reply.content = reply.content ? `${reply.content}\n\n**${error}**` : error;
    this.finishReply(reply);
  }

  private finishReply(reply: Message) {
    const follow = this.isAtBottom();
    reply.loading = false;
    this.isLoading = false;
    this.loadUsage();
    this.cdr.detectChanges();
    if (follow) this.scrollToBottom();
  }

  // Don't pull the page down if the user scrolled up to read
  private isAtBottom(): boolean {
    const el = document.getElementById('chat-messages');
    return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  }

  askSuggestion(question: string) {
    this.question = question;
    this.ask();
  }

  onOverviewLoaded(overview: OverviewContent) {
    if (overview.suggestedQuestions.length) {
      this.suggestions = overview.suggestedQuestions;
      this.cdr.detectChanges();
    }
  }

  openTour() {
    this.router.navigate(['/explore', this.repoId], { queryParams: { tour: 1 } });
  }

  onHistoryItemSelected(item: any) {
    this.activeDrawer = null;
    this.cdr.detectChanges();
    this.messages.push({ role: 'user', content: item.question });
    this.messages.push({
      role: 'assistant',
      content: item.answer,
      id: item.id,
      citations: item.sources || [],
      verification: item.verification,
      loading: false,
    });

    this.scrollToBottom();
    this.cdr.detectChanges();
  }

  onHistorySelected(question: string) {
    this.activeDrawer = null;
    this.cdr.detectChanges();
    this.question = question;
    setTimeout(() => {
      this.ask();
      this.scrollToBottom();
    }, 100);
  }

  onKeydown(event: KeyboardEvent) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      this.ask();
    }
  }

  goBack() {
    this.router.navigate(['/dashboard']);
  }

  scrollToBottom(delay = 100) {
    if (!isPlatformBrowser(this.platformId)) return;
    setTimeout(() => {
      const el = document.getElementById('chat-messages');
      if (el) el.scrollTop = el.scrollHeight;
    }, delay);
  }

  toggleDrawer(drawer: 'files' | 'history') {
    this.activeDrawer = this.activeDrawer === drawer ? null : drawer;
  }

  startResize(event: MouseEvent | TouchEvent): void {
    this.isResizing = true;
    this.resizerRef.nativeElement.classList.add('dragging');
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    if (event.preventDefault) event.preventDefault();
  }

  @HostListener('document:mousemove', ['$event'])
  onResizeMove(event: MouseEvent): void {
    if (!this.isResizing) return;
    const shell = document.querySelector('.chat-shell') as HTMLElement;
    const leftPanel = document.querySelector('.assistant-panel') as HTMLElement;
    if (!shell || !leftPanel) return;

    const minWidth = 280;
    const maxWidth = shell.clientWidth - minWidth - 5;
    const newWidth = Math.max(minWidth, Math.min(event.clientX, maxWidth));
    leftPanel.style.width = `${newWidth}px`;
  }

  @HostListener('document:touchmove', ['$event'])
  onResizeTouchMove(event: TouchEvent): void {
    if (!this.isResizing) return;
    const shell = document.querySelector('.chat-shell') as HTMLElement;
    const leftPanel = document.querySelector('.assistant-panel') as HTMLElement;
    if (!shell || !leftPanel) return;

    const touch = event.touches[0];
    const minWidth = 280;
    const maxWidth = shell.clientWidth - minWidth - 5;
    const newWidth = Math.max(minWidth, Math.min(touch.clientX, maxWidth));
    leftPanel.style.width = `${newWidth}px`;
  }

  @HostListener('document:mouseup')
  @HostListener('document:touchend')
  stopResize(): void {
    if (!this.isResizing) return;
    this.isResizing = false;
    this.resizerRef.nativeElement.classList.remove('dragging');
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  }

  /* ── Code viewer ── */

  onFileSelected(path: string) {
    this.activeDrawer = null;
    this.openFile(path);
  }

  openFile(path: string) {
    this.selectedFile = path;
    this.highlightRange = null;

    const existingIndex = this.openTabs.findIndex((t) => t.path === path);
    if (existingIndex >= 0) {
      this.activeTabIndex = existingIndex;
    } else {
      const tab: FileTab = { path, lines: [], loading: true };
      this.openTabs.push(tab);
      this.activeTabIndex = this.openTabs.length - 1;
      this.fetchFileContent(path, tab);
    }

    if (isPlatformBrowser(this.platformId)) {
      this.socketService.emitFileCursor(path, 1);
    }
  }

  closeTab(index: number, event: MouseEvent) {
    event.stopPropagation();
    this.openTabs.splice(index, 1);
    // With no files left this becomes -1, which is the Overview tab.
    if (index < this.activeTabIndex || this.activeTabIndex >= this.openTabs.length) {
      this.activeTabIndex--;
    }
    this.highlightRange = null;
    this.selectedFile = this.activeTab?.path || '';
  }

  selectTab(index: number) {
    this.activeTabIndex = index;
    this.highlightRange = null;
    this.selectedFile = this.openTabs[index]?.path || '';
  }

  private fetchFileContent(path: string, tab: FileTab) {
    this.queryService.getFileContent(this.repoId, path).subscribe({
      next: (res: { content: string }) => {
        tab.lines = this.highlightCode(res.content, path);
        tab.loading = false;
        this.cdr.detectChanges();
        this.scrollToHighlight();
      },
      error: () => {
        tab.error = 'Could not load file content.';
        tab.loading = false;
        this.cdr.detectChanges();
      },
    });
  }

  get activeTab(): FileTab | undefined {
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

  isHighlighted(lineNumber: number): boolean {
    if (!this.highlightRange) return false;
    return lineNumber >= this.highlightRange.start && lineNumber <= this.highlightRange.end;
  }

  jumpToCitation(citation: Citation) {
    this.openFile(citation.file);
    this.highlightRange = { start: citation.startLine, end: citation.endLine };

    this.cdr.detectChanges();
    this.scrollToHighlight();
  }

  private scrollToHighlight() {
    if (!this.highlightRange) return;
    const line = this.codeScrollRef?.nativeElement.querySelector(
      `[data-line="${this.highlightRange.start}"]`,
    );
    line?.scrollIntoView({ block: 'start' });
  }

  private highlightCode(code: string, path: string): SafeHtml[] {
    return highlightLines(code, path).map((line) => this.sanitizer.bypassSecurityTrustHtml(line));
  }

  ngOnDestroy() {
    this.answer?.unsubscribe();
    this.socketService.disconnect();
  }
}