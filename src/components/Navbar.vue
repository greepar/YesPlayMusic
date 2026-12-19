<template>
  <div>
    <nav :class="{ 'has-custom-titlebar': hasCustomTitlebar }">
      <Win32Titlebar v-if="enableWin32Titlebar" />
      <LinuxTitlebar v-if="enableLinuxTitlebar" />
      <div class="navigation-buttons">
        <button-icon @click="go('back')"
          ><svg-icon icon-class="arrow-left"
        /></button-icon>
        <button-icon @click="go('forward')"
          ><svg-icon icon-class="arrow-right"
        /></button-icon>
      </div>
      <div class="navigation-links">
        <router-link to="/" :class="{ active: $route.name === 'home' }">{{
          $t('nav.home')
        }}</router-link>
        <router-link
          to="/explore"
          :class="{ active: $route.name === 'explore' }"
          @pointerenter="prepareExplore"
          @pointerdown="prepareExplore"
          >{{ $t('nav.explore') }}</router-link
        >
        <router-link
          to="/library"
          :class="{ active: $route.name === 'library' }"
          >{{ $t('nav.library') }}</router-link
        >
      </div>
      <div class="right-part">
        <div class="search-box">
          <div class="container" :class="{ active: inputFocus }">
            <svg-icon icon-class="search" />
            <div class="input">
              <input
                ref="searchInput"
                v-model="keywords"
                type="search"
                :placeholder="inputFocus ? '' : $t('nav.search')"
                @keydown.enter.prevent="onEnter"
                @keydown.down.prevent="moveActive(1)"
                @keydown.up.prevent="moveActive(-1)"
                @keydown.esc="closeSuggest"
                @focus="onFocus"
                @blur="onBlur"
              />
            </div>
          </div>
          <transition name="suggest-pop">
            <div
              v-if="showSuggest"
              class="suggest-panel"
              @mousedown.prevent
            >
              <template v-for="section in suggestSections" :key="section.key">
                <div v-if="section.title" class="suggest-title">
                  {{ section.title }}
                </div>
                <div
                  v-for="item in section.items"
                  :key="item.key"
                  class="suggest-item"
                  :class="{ active: item.index === activeIndex }"
                  @mouseenter="activeIndex = item.index"
                  @click="selectSuggest(item)"
                >
                  <svg-icon :icon-class="item.icon" />
                  <span class="name">{{ item.name }}</span>
                  <span v-if="item.sub" class="sub">{{ item.sub }}</span>
                </div>
              </template>
              <div
                v-if="suggestLoading && suggestItems.length <= 1"
                class="suggest-loading"
                >…</div
              >
            </div>
          </transition>
        </div>
        <img
          v-virtual-image="avatarUrl"
          class="avatar"
          loading="lazy"
          @click="showUserProfileMenu"
        />
      </div>
    </nav>

    <ContextMenu ref="userProfileMenu">
      <div class="item" @click="toSettings">
        <svg-icon icon-class="settings" />
        {{ $t('library.userProfileMenu.settings') }}
      </div>
      <div v-if="!isLooseLoggedIn" class="item" @click="toLogin">
        <svg-icon icon-class="login" />
        {{ $t('login.login') }}
      </div>
      <div v-if="isLooseLoggedIn" class="item" @click="logout">
        <svg-icon icon-class="logout" />
        {{ $t('library.userProfileMenu.logout') }}
      </div>
      <hr />
      <div class="item" @click="toGitHub">
        <svg-icon icon-class="github" />
        {{ $t('nav.github') }}
      </div>
    </ContextMenu>
  </div>
</template>

<script>
import { mapState } from 'vuex';
import { isLooseLoggedIn, doLogout } from '@/utils/auth';
import { preloadExplore } from '@/router';
import { searchSuggest } from '@/api/others';
import { getTrackDetail } from '@/api/track';
import { parseNeteaseInput } from '@/utils/neteaseLink';

const LINK_ROUTES = {
  playlist: 'playlist',
  album: 'album',
  artist: 'artist',
  mv: 'mv',
};
const joinNames = list => (list || []).map(a => a?.name).filter(Boolean).join(' / ');

// import icons for win32 title bar
// icons by https://github.com/microsoft/vscode-codicons
import 'vscode-codicons/dist/codicon.css';

import Win32Titlebar from '@/components/Win32Titlebar.vue';
import LinuxTitlebar from '@/components/LinuxTitlebar.vue';
import ContextMenu from '@/components/ContextMenu.vue';
import ButtonIcon from '@/components/ButtonIcon.vue';

export default {
  name: 'Navbar',
  components: {
    Win32Titlebar,
    LinuxTitlebar,
    ButtonIcon,
    ContextMenu,
  },
  data() {
    return {
      inputFocus: false,
      langs: ['zh-CN', 'zh-TW', 'en', 'tr'],
      keywords: '',
      suggest: null,
      keywordSuggest: [],
      idTrack: null,
      suggestLoading: false,
      suggestOpen: false,
      activeIndex: -1,
      enableWin32Titlebar: false,
      enableLinuxTitlebar: false,
    };
  },
  computed: {
    ...mapState(['settings', 'data']),
    isLooseLoggedIn() {
      return isLooseLoggedIn();
    },
    avatarUrl() {
      return this.data?.user?.avatarUrl && this.isLooseLoggedIn
        ? `${this.data?.user?.avatarUrl}?param=512y512`
        : 'http://s4.music.126.net/style/web2/img/default/default_avatar.jpg?param=60y60';
    },
    hasCustomTitlebar() {
      return this.enableWin32Titlebar || this.enableLinuxTitlebar;
    },
    parsedInput() {
      return parseNeteaseInput(this.keywords);
    },
    suggestSections() {
      const keywords = this.keywords.trim();
      if (!keywords) return [];
      let index = 0;
      const make = (item, extra) => ({ ...item, ...extra, index: index++ });
      const sections = [];
      const parsed = this.parsedInput;

      const top = [];
      if (parsed && parsed.type === 'song' && this.idTrack?.id === parsed.id) {
        const t = this.idTrack;
        top.push(
          make(
            { kind: 'song', id: t.id, key: `id-${t.id}`, icon: 'play' },
            { name: t.name, sub: `ID ${t.id} · ${joinNames(t.ar)}` }
          )
        );
      } else if (parsed && LINK_ROUTES[parsed.type]) {
        top.push(
          make(
            { kind: parsed.type, id: parsed.id, key: `link-${parsed.id}` },
            {
              icon: 'search',
              name: `${this.$t(`search.${parsed.type === 'artist' ? 'artist' : parsed.type}`)} ${parsed.id}`,
            }
          )
        );
      }
      if (!parsed || !parsed.fromLink) {
        top.push(
          make(
            { kind: 'search', key: 'search', icon: 'search' },
            { name: `${this.$t('search.searchFor')} “${keywords}”` }
          )
        );
      }
      sections.push({ key: 'top', items: top });

      if (!parsed || !parsed.fromLink) {
        const lowerKeywords = keywords.toLowerCase();
        const completions = (this.keywordSuggest || [])
          .map(item => item?.keyword)
          .filter(kw => kw && kw.toLowerCase() !== lowerKeywords)
          .slice(0, 6)
          .map(kw =>
            make(
              {
                kind: 'keyword',
                keyword: kw,
                key: `kw-${kw}`,
                icon: 'search',
              },
              { name: kw }
            )
          );
        if (completions.length) {
          sections.push({ key: 'kw', items: completions });
        }
      }

      const result = (!parsed || !parsed.fromLink) && this.suggest;
      if (!result) return sections;
      const songs = (result.songs || []).slice(0, 5).map(s =>
        make(
          { kind: 'song', id: s.id, key: `song-${s.id}`, icon: 'play' },
          { name: s.name, sub: joinNames(s.artists) }
        )
      );
      const artists = (result.artists || []).slice(0, 3).map(a =>
        make(
          { kind: 'artist', id: a.id, key: `artist-${a.id}`, icon: 'search' },
          { name: a.name }
        )
      );
      const albums = (result.albums || []).slice(0, 3).map(a =>
        make(
          { kind: 'album', id: a.id, key: `album-${a.id}`, icon: 'list' },
          { name: a.name, sub: a.artist?.name }
        )
      );
      const playlists = (result.playlists || []).slice(0, 3).map(p =>
        make(
          {
            kind: 'playlist',
            id: p.id,
            key: `playlist-${p.id}`,
            icon: 'list',
          },
          { name: p.name }
        )
      );
      if (songs.length)
        sections.push({ key: 's', title: this.$t('search.song'), items: songs });
      if (artists.length)
        sections.push({
          key: 'ar',
          title: this.$t('search.artist'),
          items: artists,
        });
      if (albums.length)
        sections.push({
          key: 'al',
          title: this.$t('search.album'),
          items: albums,
        });
      if (playlists.length)
        sections.push({
          key: 'pl',
          title: this.$t('search.playlist'),
          items: playlists,
        });
      return sections;
    },
    suggestItems() {
      return this.suggestSections.flatMap(section => section.items);
    },
    showSuggest() {
      return (
        this.suggestOpen &&
        this.inputFocus &&
        this.keywords.trim() !== '' &&
        this.suggestItems.length > 0
      );
    },
  },
  watch: {
    keywords() {
      if (this.skipNextSuggest) {
        this.skipNextSuggest = false;
        return;
      }
      this.activeIndex = -1;
      this.suggestOpen = true;
      clearTimeout(this.suggestTimer);
      this.suggestTimer = setTimeout(() => this.fetchSuggest(), 200);
    },
  },
  beforeUnmount() {
    clearTimeout(this.suggestTimer);
    clearTimeout(this.blurTimer);
  },
  created() {
    if (
      process.env.IS_ELECTRON === true &&
      /Windows/i.test(navigator.userAgent)
    ) {
      this.enableWin32Titlebar = true;
    } else if (
      process.env.IS_ELECTRON === true &&
      /Linux/i.test(navigator.userAgent) &&
      this.settings.linuxEnableCustomTitlebar
    ) {
      this.enableLinuxTitlebar = true;
    }
  },
  methods: {
    prepareExplore() {
      preloadExplore().catch(() => {});
    },
    go(where) {
      if (where === 'back') this.$router.go(-1);
      else this.$router.go(1);
    },
    fetchSuggest() {
      const keywords = this.keywords.trim();
      const seq = (this.suggestSeq = (this.suggestSeq || 0) + 1);
      if (!keywords) {
        this.suggest = null;
        this.keywordSuggest = [];
        this.idTrack = null;
        this.suggestLoading = false;
        return;
      }
      const parsed = parseNeteaseInput(keywords);
      this.suggestLoading = true;
      const tasks = [];
      if (parsed && parsed.type === 'song') {
        tasks.push(
          getTrackDetail(String(parsed.id))
            .then(data => {
              if (seq !== this.suggestSeq) return;
              this.idTrack = data?.songs?.[0] ?? null;
            })
            .catch(() => {
              if (seq === this.suggestSeq) this.idTrack = null;
            })
        );
      } else {
        this.idTrack = null;
      }
      if (!parsed || !parsed.fromLink) {
        tasks.push(
          searchSuggest(keywords, 'mobile')
            .then(data => {
              if (seq !== this.suggestSeq) return;
              this.keywordSuggest = data?.result?.allMatch ?? [];
            })
            .catch(() => {
              if (seq === this.suggestSeq) this.keywordSuggest = [];
            })
        );
        tasks.push(
          searchSuggest(keywords)
            .then(data => {
              if (seq !== this.suggestSeq) return;
              this.suggest = data?.result ?? null;
            })
            .catch(() => {
              if (seq === this.suggestSeq) this.suggest = null;
            })
        );
      } else {
        this.suggest = null;
        this.keywordSuggest = [];
      }
      Promise.all(tasks).finally(() => {
        if (seq === this.suggestSeq) this.suggestLoading = false;
      });
    },
    onFocus() {
      clearTimeout(this.blurTimer);
      this.inputFocus = true;
      this.suggestOpen = true;
    },
    onBlur() {
      // Let a click on a suggestion land before the panel disappears.
      this.blurTimer = setTimeout(() => {
        this.inputFocus = false;
      }, 120);
    },
    closeSuggest() {
      this.suggestOpen = false;
      this.activeIndex = -1;
    },
    moveActive(step) {
      if (!this.showSuggest) {
        this.suggestOpen = true;
        return;
      }
      const count = this.suggestItems.length;
      if (!count) return;
      let next = this.activeIndex + step;
      if (next < 0) next = count - 1;
      if (next >= count) next = 0;
      this.activeIndex = next;
    },
    onEnter(e) {
      if (e?.isComposing) return;
      const item =
        this.showSuggest && this.activeIndex >= 0
          ? this.suggestItems[this.activeIndex]
          : null;
      if (item) this.selectSuggest(item);
      else this.doSearch();
    },
    selectSuggest(item) {
      this.closeSuggest();
      switch (item.kind) {
        case 'search':
          this.doSearch();
          break;
        case 'keyword':
          this.skipNextSuggest = true;
          this.keywords = item.keyword;
          this.doSearch(item.keyword);
          this.$refs.searchInput?.blur();
          break;
        case 'song':
          this.$store.state.player.addTrackToPlayNext(item.id, true);
          this.$refs.searchInput?.blur();
          break;
        default:
          if (LINK_ROUTES[item.kind]) {
            this.$router.push({
              name: LINK_ROUTES[item.kind],
              params: { id: String(item.id) },
            });
            this.$refs.searchInput?.blur();
          }
      }
    },
    doSearch(overrideKeywords) {
      const raw = (overrideKeywords ?? this.keywords).trim();
      if (!raw) return;
      this.closeSuggest();
      const parsed = parseNeteaseInput(raw);
      if (parsed && LINK_ROUTES[parsed.type]) {
        this.$router.push({
          name: LINK_ROUTES[parsed.type],
          params: { id: String(parsed.id) },
        });
        return;
      }
      // A song ID or share link: the search page shows the song for that ID.
      const keywords = parsed ? String(parsed.id) : raw;
      if (parsed && parsed.fromLink) {
        this.skipNextSuggest = true;
        this.keywords = keywords;
      }
      if (
        this.$route.name === 'search' &&
        this.$route.params.keywords === keywords
      ) {
        return;
      }
      this.$router.push({
        name: 'search',
        params: { keywords },
      });
    },
    showUserProfileMenu(e) {
      this.$refs.userProfileMenu.openMenu(e);
    },
    logout() {
      if (!confirm('确定要退出登录吗？')) return;
      doLogout();
      this.$router.push({ name: 'home' });
    },
    toSettings() {
      this.$router.push({ name: 'settings' });
    },
    toGitHub() {
      window.open('https://github.com/greepar/YesPlayMusic');
    },
    toLogin() {
      if (process.env.IS_ELECTRON === true) {
        this.$router.push({ name: 'loginAccount' });
      } else {
        this.$router.push({ name: 'login' });
      }
    },
  },
};
</script>

<style lang="scss" scoped>
nav {
  position: fixed;
  top: 0;
  right: 0;
  left: 0;
  display: flex;
  justify-content: space-between;
  align-items: center;
  height: 64px;
  padding: {
    right: 10vw;
    left: 10vw;
  }
  backdrop-filter: saturate(180%) blur(20px);

  background-color: var(--color-navbar-bg);
  z-index: 100;
  -webkit-app-region: drag;
}

@media (max-width: 1336px) {
  nav {
    padding: 0 max(5vw, 90px);
  }
}

@supports (-moz-appearance: none) {
  nav {
    background-color: var(--color-body-bg);
  }
}

nav.has-custom-titlebar {
  padding-top: 20px;
  -webkit-app-region: no-drag;
}

.navigation-buttons {
  flex: 1;
  display: flex;
  align-items: center;
  .svg-icon {
    height: 24px;
    width: 24px;
  }
  button {
    -webkit-app-region: no-drag;
  }
}
@media (max-width: 970px) {
  .navigation-buttons {
    flex: unset;
  }
}

.navigation-links {
  flex: 1;
  display: flex;
  justify-content: center;
  text-transform: uppercase;
  user-select: none;
  a {
    -webkit-app-region: no-drag;
    font-size: 18px;
    font-weight: 700;
    text-decoration: none;
    border-radius: 6px;
    padding: 6px 10px;
    color: var(--color-text);
    transition: 0.2s;
    -webkit-user-drag: none;
    margin: {
      right: 12px;
      left: 12px;
    }
    &:hover {
      background: var(--color-secondary-bg-for-transparent);
    }
    &:active {
      transform: scale(0.92);
      transition: 0.2s;
    }
  }
  a.active {
    color: var(--color-primary);
  }
}

.search {
  .svg-icon {
    height: 18px;
    width: 18px;
  }
}

.search-box {
  position: relative;
  display: flex;
  justify-content: flex-end;
  -webkit-app-region: no-drag;

  .suggest-pop-enter-active {
    transition: opacity 0.18s cubic-bezier(0.22, 1, 0.36, 1),
      transform 0.18s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .suggest-pop-leave-active {
    transition: opacity 0.14s cubic-bezier(0.4, 0, 1, 1),
      transform 0.14s cubic-bezier(0.4, 0, 1, 1);
  }
  .suggest-pop-enter-from,
  .suggest-pop-leave-to {
    opacity: 0;
    transform: translateY(-6px) scale(0.98);
  }

  .suggest-panel {
    position: absolute;
    top: 40px;
    right: 0;
    width: 320px;
    max-height: min(520px, 70vh);
    overflow-y: auto;
    padding: 6px;
    border-radius: 12px;
    background: var(--color-body-bg);
    border: 1px solid rgba(60, 60, 60, 0.08);
    box-shadow: 0 8px 28px rgba(0, 0, 0, 0.14);
    transform-origin: top right;
    z-index: 120;
    user-select: none;

    .suggest-title {
      font-size: 12px;
      font-weight: 600;
      opacity: 0.5;
      color: var(--color-text);
      padding: 8px 10px 4px;
    }
    .suggest-item {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 7px 10px;
      border-radius: 8px;
      cursor: pointer;
      color: var(--color-text);
      font-size: 14px;
      font-weight: 600;
      transition: background-color 0.12s ease, color 0.12s ease;
      .svg-icon {
        flex: none;
        margin: 0;
        opacity: 0.5;
      }
      .name {
        flex: none;
        max-width: 65%;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
      }
      .sub {
        flex: 1;
        min-width: 0;
        font-size: 12px;
        font-weight: 500;
        opacity: 0.58;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
      }
      &.active {
        background: var(--color-primary-bg-for-transparent);
        color: var(--color-primary);
        .svg-icon {
          opacity: 1;
          color: var(--color-primary);
        }
      }
    }
    .suggest-loading {
      padding: 6px 10px;
      opacity: 0.5;
      color: var(--color-text);
    }
  }

  .container {
    display: flex;
    align-items: center;
    height: 32px;
    background: var(--color-secondary-bg-for-transparent);
    border-radius: 8px;
    width: 200px;
  }

  .svg-icon {
    height: 15px;
    width: 15px;
    color: var(--color-text);
    opacity: 0.28;
    margin: {
      left: 8px;
      right: 4px;
    }
  }

  input {
    font-size: 16px;
    border: none;
    background: transparent;
    width: 96%;
    font-weight: 600;
    margin-top: -1px;
    color: var(--color-text);
  }

  .active {
    background: var(--color-primary-bg-for-transparent);
    input,
    .svg-icon {
      opacity: 1;
      color: var(--color-primary);
    }
  }
}

[data-theme='dark'] {
  .search-box {
    .suggest-panel {
      border-color: rgba(255, 255, 255, 0.08);
      box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
    }
    .active {
      input,
      .svg-icon {
        color: var(--color-text);
      }
    }
  }
}

.right-part {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  .avatar {
    user-select: none;
    height: 30px;
    margin-left: 12px;
    vertical-align: -7px;
    border-radius: 50%;
    cursor: pointer;
    -webkit-app-region: no-drag;
    -webkit-user-drag: none;
    &:hover {
      filter: brightness(80%);
    }
  }
  .search-button {
    display: none;
    -webkit-app-region: no-drag;
  }
}
</style>
