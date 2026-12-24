import { ComponentFixture, TestBed } from '@angular/core/testing';

import { GithubAccessTabComponent } from './github-access-tab.component';

describe('GithubAccessTabComponent', () => {
  let component: GithubAccessTabComponent;
  let fixture: ComponentFixture<GithubAccessTabComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [GithubAccessTabComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(GithubAccessTabComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});
