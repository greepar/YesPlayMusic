import { getAlbum } from '@/api/album';
import { getArtist } from '@/api/artist';
import { fmTrash, personalFM } from '@/api/others';
import { getPlaylistDetail, intelligencePlaylist } from '@/api/playlist';
import { getLyric, getMP3, getTrackDetail, scrobble } from '@/api/track';
import store from '@/store';
import { isAccountLoggedIn } from '@/utils/auth';
import { cacheTrackSource, getTrackSource } from '@/utils/db';
import {
  getDownloadedTrack,
  getExistingLocalTrackPath,
} from '@/utils/download';
import {
  isCreateMpris,
  isCreateTray,
  isElectron,
  getElectron,
  getIpcRenderer,
} from '@/utils/platform';
import { Howl, Howler } from 'howler';
import shuffle from 'lodash/shuffle';

const PLAY_PAUSE_FADE_DURATION = 200;
let pauseFadeSeq = 0;
// Latest playlist/album/artist load; older responses are ignored.
let listRequestSeq = 0;

const INDEX_IN_PLAY_NEXT = -1;

/**
 * @readonly
 * @enum {string}
 */
const UNPLAYABLE_CONDITION = {
  PLAY_NEXT_TRACK: 'playNextTrack',
  PLAY_PREV_TRACK: 'playPrevTrack',
};

const electron = getElectron();
const ipcRenderer = getIpcRenderer();
const delay = ms =>
  new Promise(resolve => {
    setTimeout(() => {
      resolve('');
    }, ms);
  });
const excludeSaveKeys = [
  '_playing',
  '_playRequested',
  '_personalFMLoading',
  '_personalFMNextLoading',
];

function setTitle(track) {
  document.title = track
    ? `${track.name} · ${track.ar[0].name} - YesPlayMusic`
    : 'YesPlayMusic';
  if (isCreateTray) {
    ipcRenderer?.send('updateTrayTooltip', document.title);
  }
  store.commit('updateTitle', document.title);
}

function setTrayLikeState(isLiked) {
  if (isCreateTray) {
    ipcRenderer?.send('updateTrayLikeState', isLiked);
  }
}

export default class {
  constructor() {
    // 播放器状态
    this._playing = false; // 是否正在播放中
    this._playRequested = false; // 异步加载期间是否收到过播放请求
    this._progress = 0; // 当前播放歌曲的进度
    this._enabled = false; // 是否启用Player
    this._repeatMode = 'off'; // off | on | one
    this._shuffle = false; // true | false
    this._reversed = false;
    this._volume = 1; // 0 to 1
    this._volumeBeforeMuted = 1; // 用于保存静音前的音量
    this._personalFMLoading = false; // 是否正在私人FM中加载新的track
    this._personalFMNextLoading = false; // 是否正在缓存私人FM的下一首歌曲
    this._loadGeneration = 0;
    this._loading = false;
    this._pendingSeek = null;
    this._cacheTimer = null;
    this._audioRecoveryAttempts = 0;

    // 播放信息
    this._list = []; // 播放列表
    this._current = 0; // 当前播放歌曲在播放列表里的index
    this._shuffledList = []; // 被随机打乱的播放列表，随机播放模式下会使用此播放列表
    this._shuffledCurrent = 0; // 当前播放歌曲在随机列表里面的index
    this._playlistSource = { type: 'album', id: 123 }; // 当前播放列表的信息
    this._currentTrack = { id: 86827685 }; // 当前播放歌曲的详细信息
    this._playNextList = []; // 当这个list不为空时，会优先播放这个list的歌
    this._isPersonalFM = false; // 是否是私人FM模式
    this._personalFMTrack = { id: 0 }; // 私人FM当前歌曲
    this._personalFMNextTrack = {
      id: 0,
    }; // 私人FM下一首歌曲信息（为了快速加载下一首）

    /**
     * The blob records for cleanup.
     *
     * @private
     * @type {string[]}
     */
    this.createdBlobRecords = [];

    // howler (https://github.com/goldfire/howler.js)
    this._howler = null;
    Object.defineProperty(this, '_howler', {
      enumerable: false,
    });
    this._cloudDecode = null;
    Object.defineProperty(this, '_cloudDecode', { enumerable: false });
    this._cloudWav = null;
    Object.defineProperty(this, '_cloudWav', { enumerable: false });
    // Id of an in-flight pause fade-out; play() cancels it. A number, not an
    // object: reading an object back through the reactive store wraps it, so
    // an identity check would never match.
    this._pauseFade = null;
    Object.defineProperty(this, '_pauseFade', {
      enumerable: false,
      writable: true,
    });

    // _init() is called by the store once this instance is reactive (see
    // store/index.js); timers started here would mutate the raw object and
    // never update the UI.

    window.yesplaymusic = {};
    window.yesplaymusic.player = this;
  }

  get repeatMode() {
    return this._repeatMode;
  }
  set repeatMode(mode) {
    if (this._isPersonalFM) return;
    if (!['off', 'on', 'one'].includes(mode)) {
      console.warn("repeatMode: invalid args, must be 'on' | 'off' | 'one'");
      return;
    }
    this._repeatMode = mode;
    if (this._playlistSource?.type === 'intelligence') {
      this._playlistSource = { ...this._playlistSource, type: 'playlist' };
    }
  }
  get shuffle() {
    return this._shuffle;
  }
  set shuffle(shuffle) {
    if (this._isPersonalFM) return;
    if (shuffle !== true && shuffle !== false) {
      console.warn('shuffle: invalid args, must be Boolean');
      return;
    }
    this._shuffle = shuffle;
    if (shuffle && this._playlistSource?.type === 'intelligence') {
      this._playlistSource = { ...this._playlistSource, type: 'playlist' };
    }
    if (shuffle) {
      this._shuffleTheList();
    }
    // 同步当前歌曲在列表中的下标
    this.current = this.list.indexOf(this.currentTrackID);
  }
  get reversed() {
    return this._reversed;
  }
  set reversed(reversed) {
    if (this._isPersonalFM) return;
    if (reversed !== true && reversed !== false) {
      console.warn('reversed: invalid args, must be Boolean');
      return;
    }
    console.log('changing reversed to:', reversed);
    this._reversed = reversed;
  }
  get volume() {
    return this._volume;
  }
  set volume(volume) {
    this._volume = volume;
    this._howler?.volume(volume);
  }
  get list() {
    return this.shuffle ? this._shuffledList : this._list;
  }
  set list(list) {
    this._list = list;
  }
  get current() {
    return this.shuffle ? this._shuffledCurrent : this._current;
  }
  set current(current) {
    if (this.shuffle) {
      this._shuffledCurrent = current;
    } else {
      this._current = current;
    }
  }
  get enabled() {
    return this._enabled;
  }
  get playing() {
    // A requested track that is still loading already counts as playing, so
    // the button shows pause right away instead of after buffering.
    return this._playing || (this._loading && this._playRequested);
  }
  get currentTrack() {
    return this._currentTrack;
  }
  get currentTrackID() {
    return this._currentTrack?.id ?? 0;
  }
  get playlistSource() {
    return this._playlistSource;
  }
  get playNextList() {
    return this._playNextList;
  }
  get isPersonalFM() {
    return this._isPersonalFM;
  }
  get personalFMTrack() {
    return this._personalFMTrack;
  }
  get currentTrackDuration() {
    const mediaDuration = this._howler?._sounds?.[0]?._node?.duration;
    const trackDuration =
      this._currentTrack.dt ||
      (Number.isFinite(mediaDuration) && mediaDuration > 0
        ? mediaDuration * 1000
        : 1000);
    let duration = ~~(trackDuration / 1000);
    return duration > 1 ? duration - 1 : duration;
  }
  get progress() {
    return this._progress;
  }
  get sourceKind() {
    return this._howler?._src?.includes('kuwo.cn') ? 'kuwo' : '';
  }
  set progress(value) {
    // Go through seek() so _progress (what the slider shows) updates at once
    // and seeks during loading are handled; a bare Howler seek left the
    // slider jumping back until the next progress tick.
    if (this._howler) this.seek(value);
  }
  get isCurrentTrackLiked() {
    return store.state.liked.songs.includes(this.currentTrack.id);
  }

  _init() {
    this._loadSelfFromLocalStorage();
    this._howler?.volume(this.volume);

    if (this._enabled) {
      // 恢复当前播放歌曲
      setTimeout(() => {
        this._replaceCurrentTrack(this.currentTrackID, false).then(() => {
          this._howler?.seek(
            localStorage.getItem('playerCurrentTrackTime') ?? 0
          );
        });
      }, 0);
      this._initMediaSession();
    }

    this._setIntervals();

    // 初始化私人FM
    if (
      this._personalFMTrack.id === 0 ||
      this._personalFMNextTrack.id === 0 ||
      this._personalFMTrack.id === this._personalFMNextTrack.id
    ) {
      personalFM().then(result => {
        this._personalFMTrack = result.data[0];
        this._personalFMNextTrack = result.data[1];
        return this._personalFMTrack;
      });
    }
  }
  _setPlaying(isPlaying) {
    this._playing = isPlaying;
    if (isCreateTray) {
      ipcRenderer?.send('updateTrayPlayState', this._playing);
    }
  }
  _setIntervals() {
    // 同步播放进度
    // TODO: 如果 _progress 在别的地方被改变了，
    // 这个定时器会覆盖之前改变的值，是bug
    setInterval(() => {
      if (this._howler === null) return;
      this._progress = this._howler.seek();
      localStorage.setItem('playerCurrentTrackTime', this._progress);
      if (isCreateMpris) {
        ipcRenderer?.send('playerCurrentTrackTime', this._progress);
      }
    }, 1000);
  }
  _getNextTrack() {
    const next = this._reversed ? this.current - 1 : this.current + 1;

    if (this._playNextList.length > 0) {
      let trackID = this._playNextList[0];
      return [trackID, INDEX_IN_PLAY_NEXT];
    }

    // 循环模式开启，则重新播放当前模式下的相对的下一首
    if (this.repeatMode === 'on') {
      if (this._reversed && this.current === 0) {
        // 倒序模式，当前歌曲是第一首，则重新播放列表最后一首
        return [this.list[this.list.length - 1], this.list.length - 1];
      } else if (this.list.length === this.current + 1) {
        // 正序模式，当前歌曲是最后一首，则重新播放第一首
        return [this.list[0], 0];
      }
    }

    // 返回 [trackID, index]
    return [this.list[next], next];
  }
  _getPrevTrack() {
    const next = this._reversed ? this.current + 1 : this.current - 1;

    // 循环模式开启，则重新播放当前模式下的相对的下一首
    if (this.repeatMode === 'on') {
      if (this._reversed && this.current === 0) {
        // 倒序模式，当前歌曲是最后一首，则重新播放列表第一首
        return [this.list[0], 0];
      } else if (this.list.length === this.current + 1) {
        // 正序模式，当前歌曲是第一首，则重新播放列表最后一首
        return [this.list[this.list.length - 1], this.list.length - 1];
      }
    }

    // 返回 [trackID, index]
    return [this.list[next], next];
  }
  async _shuffleTheList(firstTrackID = this.currentTrackID) {
    if (!Array.isArray(this._list) || this._list.length === 0) {
      this._shuffledList = [];
      return;
    }
    let list = this._list.filter(tid => tid !== firstTrackID);
    if (firstTrackID === 'first') list = this._list;
    this._shuffledList = shuffle(list);
    if (firstTrackID !== 'first' && firstTrackID) {
      this._shuffledList.unshift(firstTrackID);
    }
  }
  async _scrobble(track, time, completed = false) {
    if (!track?.id) return;
    const artistName = track.ar?.[0]?.name || track.artists?.[0]?.name || '';
    console.debug(
      `[debug][Player.js] scrobble track 👉 ${track.name} by ${artistName} 👉 time:${time} completed: ${completed}`
    );
    const trackDuration = ~~(track.dt / 1000);
    time = completed ? trackDuration : ~~time;
    scrobble({
      id: track.id,
      sourceid: this.playlistSource?.id || 0,
      time,
    }).catch(() => {});
  }
  _playAudioSource(source, autoplay = true, track = this.currentTrack) {
    const requested = autoplay || this._playRequested;
    // A pause fade on the previous Howl never completes once it is unloaded.
    this._pauseFade = null;
    Howler.unload();
    // Howler defaults HTML5 audio to `canplaythrough`. For a remote FLAC this
    // can mean waiting for most (or all) of the file even though Chromium can
    // already play and supports byte-range seeking. `canplay` is the correct
    // readiness signal for streaming media.
    Howler._canPlayEvent = 'canplay';
    this._howler = new Howl({
      src: [source],
      html5: true,
      preload: true,
      ...(source === this._cloudWav ? { format: ['wav'] } : {}),
      onend: () => {
        this._nextTrackCallback();
      },
      onload: () => {
        this._loading = false;
        this._audioRecoveryAttempts = 0;
        if (this._pendingSeek !== null) {
          const target = this._pendingSeek;
          this._pendingSeek = null;
          this._howler?.seek(target);
        }
      },
    });
    const sound = this._howler?._sounds?.[0];
    const media = sound?._node;
    if (media) {
      const isCurrentMedia = () => this._howler?._sounds?.[0]?._node === media;
      const applyPendingSeek = () => {
        if (!isCurrentMedia() || this._pendingSeek === null) return;
        const target = this._pendingSeek;
        // Keep Howler's internal position in sync so its queued play starts at
        // the requested point instead of resetting currentTime back to zero.
        sound._seek = target;
        sound._rateSeek = 0;
        sound._ended = false;
        if (media.readyState >= 1 && Number.isFinite(media.duration)) {
          try {
            media.currentTime = target;
          } catch (error) {
            console.debug('[debug][Player.js] early seek deferred', error);
          }
        }
      };
      media.addEventListener('loadedmetadata', applyPendingSeek);
      media.addEventListener('seeking', () => {
        if (isCurrentMedia()) this._loading = true;
      });
      media.addEventListener('waiting', () => {
        if (isCurrentMedia()) this._loading = true;
      });
      media.addEventListener('canplay', () => {
        if (isCurrentMedia()) this._loading = false;
      });
      media.addEventListener('playing', () => {
        if (isCurrentMedia()) this._loading = false;
      });
      applyPendingSeek();
    }
    this._howler.on('loaderror', (_, errCode) => {
      // https://developer.mozilla.org/en-US/docs/Web/API/MediaError/code
      // An aborted request is expected when changing tracks or replacing a
      // stream. It must not trigger a reload or skip to another song.
      if (errCode === 1) return;
      if (errCode === 4) {
        // code 4: MEDIA_ERR_SRC_NOT_SUPPORTED
        this._loading = false;
        this._playRequested = false;
        this._setPlaying(false);
        store.dispatch('showToast', `无法播放: 不支持的音频格式`);
        this._playNextTrack(this.isPersonalFM);
      } else if (errCode === 2 && this._audioRecoveryAttempts < 1) {
        // Refresh an expired URL once for a genuine network error. Rebuilding
        // the Howl repeatedly made long seeks slower and could loop forever.
        const t = this._pendingSeek ?? this.progress;
        const shouldResume = this._playing;
        this._audioRecoveryAttempts += 1;
        this._replaceCurrentTrackAudio(this.currentTrack, false, false).then(
          replaced => {
            // 如果 replaced 为 false，代表当前的 track 已经不是这里想要替换的track
            // 此时则不修改当前的歌曲进度
            if (replaced) {
              this.seek(t, false);
              if (shouldResume) this.play();
            }
          }
        );
      } else {
        this._loading = false;
        this._playRequested = false;
        this._setPlaying(false);
        store.dispatch(
          'showToast',
          errCode === 3 ? '音频解码失败，跳过播放' : '音频加载失败，跳过播放'
        );
        this._playNextTrack(this.isPersonalFM);
      }
    });
    // A click can arrive while track metadata, IndexedDB or the source URL is
    // still loading and `_howler` does not exist yet. Preserve that first
    // click instead of requiring another click after construction.
    if (requested) {
      this.play();
      if (this._currentTrack.name) {
        setTitle(this._currentTrack);
      }
      setTrayLikeState(store.state.liked.songs.includes(this.currentTrack.id));
    }
    this._scheduleTrackCache(track, source);
    this.setOutputDevice();
  }

  _scheduleTrackCache(track, source) {
    if (
      !store.state.settings.automaticallyCacheSongs ||
      !track?.id ||
      typeof source !== 'string' ||
      source.startsWith('blob:') ||
      source.startsWith('file:')
    )
      return;
    clearTimeout(this._cacheTimer);
    // Start the streaming request first. Downloading the complete file before
    // playback used to compete with Chromium's media range requests and made
    // track changes and long seeks appear frozen.
    const cacheWhenPlaybackIsNotCompeting = () => {
      if (track.id !== this.currentTrackID) return;
      const media = this._howler?._sounds?.[0]?._node;
      const buffered = media?.buffered;
      const bufferedUntil = buffered?.length
        ? buffered.end(buffered.length - 1)
        : 0;
      // Never let the optional full-file cache download compete with active
      // playback. Wait until the browser has buffered almost the whole track,
      // or until the user pauses it.
      if (this._playing && bufferedUntil < this.currentTrackDuration - 5) {
        this._cacheTimer = setTimeout(cacheWhenPlaybackIsNotCompeting, 5000);
        return;
      }
      Promise.resolve(cacheTrackSource(track, source)).catch(error => {
        console.debug('[debug][Player.js] cache current track failed', error);
      });
    };
    this._cacheTimer = setTimeout(cacheWhenPlaybackIsNotCompeting, 5000);
  }
  _getAudioSourceBlobURL(data) {
    // Create a new object URL.
    const source = URL.createObjectURL(
      data instanceof Blob ? data : new Blob([data])
    );

    // Clean up the previous object URLs since we've created a new one.
    // Revoke object URLs can release the memory taken by a Blob,
    // which occupied a large proportion of memory.
    const activeSource = this._howler?._src;
    for (const url of this.createdBlobRecords) {
      if (url === activeSource) continue;
      URL.revokeObjectURL(url);
    }

    // Then, we replace the createBlobRecords with new one with
    // our newly created object URL.
    this.createdBlobRecords = [
      ...this.createdBlobRecords.filter(url => url === activeSource),
      source,
    ];

    return source;
  }
  _getAudioSourceFromCache(id) {
    return getTrackSource(id).then(t => {
      if (!t) return null;
      return this._getAudioSourceBlobURL(t.source);
    });
  }
  _getAudioSourceFromNetease(track) {
    if (isAccountLoggedIn()) {
      return getMP3(track.id).then(result => {
        if (!result.data[0]) return null;
        if (!result.data[0].url) return null;
        if (result.data[0].freeTrialInfo !== null) return null; // 跳过只能试听的歌曲
        const source = result.data[0].url.replace(/^http:/, 'https:');
        return source;
      });
    } else {
      return new Promise(resolve => {
        resolve(`https://music.163.com/song/media/outer/url?id=${track.id}`);
      });
    }
  }
  async _getAudioSource(track) {
    if (isElectron) {
      const localPath = await getExistingLocalTrackPath(track.id);
      if (localPath) {
        const normalized = localPath.replace(/\\/g, '/');
        const absolute = normalized.startsWith('/')
          ? normalized
          : `/${normalized}`;
        return `file://${encodeURI(absolute).replace(/[?#]/g, c =>
          encodeURIComponent(c)
        )}`;
      }
    }
    return this._getAudioSourceFromCache(String(track.id)).then(source => {
      return source ?? this._getAudioSourceFromNetease(track);
    });
  }
  _replaceCurrentTrack(
    id,
    autoplay = true,
    ifUnplayableThen = UNPLAYABLE_CONDITION.PLAY_NEXT_TRACK
  ) {
    // Stop the previous song synchronously. The selected row changes at once,
    // while metadata and the stream continue loading in the background.
    this._stopCurrentAudio(autoplay);
    const generation = this._loadGeneration;
    this._playRequested = autoplay;
    const downloadedTrack = getDownloadedTrack(id);
    const cloudTrack =
      this._playlistSource?.type === 'cloudDisk' ||
      store?.state?.liked?.cloudDisk?.length
        ? store?.state?.liked?.cloudDisk?.find(
            item => (item.songId || item.simpleSong?.id) === id
          )
        : null;
    const cloudSong =
      cloudTrack?.simpleSong ||
      (cloudTrack?.songName
        ? {
            id,
            name: cloudTrack.songName,
            ar: [{ name: cloudTrack.artist || '' }],
            al: { name: cloudTrack.album || '', picUrl: '' },
            dt: 0,
          }
        : null);
    if (downloadedTrack && downloadedTrack.name) {
      this._currentTrack = downloadedTrack;
    } else if (cloudSong && cloudSong.name) {
      this._currentTrack = cloudSong;
    } else if (!this._currentTrack || this._currentTrack.id !== id) {
      this._currentTrack = { id, name: '', ar: [{ name: '' }], al: {}, dt: 0 };
    }
    const fetchTrackMetadata = async () => {
      if (downloadedTrack && downloadedTrack.name) return downloadedTrack;
      if (cloudSong && cloudSong.name) return cloudSong;
      try {
        const data = await getTrackDetail(id);
        const s = data?.songs?.[0];
        if (s) return s;
      } catch (err) {
        console.debug('[debug][Player.js] getTrackDetail failed', err);
      }
      if (downloadedTrack && (await getExistingLocalTrackPath(id))) {
        return downloadedTrack;
      }
      return cloudSong || null;
    };
    return fetchTrackMetadata()
      .then(track => {
        if (generation !== this._loadGeneration) return false;
        if (!track) {
          this._loading = false;
          store.dispatch('showToast', '无法获取歌曲信息，跳过播放');
          if (autoplay) {
            switch (ifUnplayableThen) {
              case UNPLAYABLE_CONDITION.PLAY_NEXT_TRACK:
                this._playNextTrack(this.isPersonalFM);
                break;
              case UNPLAYABLE_CONDITION.PLAY_PREV_TRACK:
                this.playPrevTrack();
                break;
            }
          }
          return false;
        }
        this._currentTrack = track;
        setTitle(track);
        this._updateMediaSessionMetaData(track);
        return this._replaceCurrentTrackAudio(
          track,
          autoplay,
          true,
          ifUnplayableThen
        );
      })
      .catch(error => {
        if (generation === this._loadGeneration) {
          this._loading = false;
          if (autoplay) {
            store.dispatch('showToast', '歌曲加载异常，跳过播放');
            this._playNextTrack(this.isPersonalFM);
          }
        }
        throw error;
      });
  }
  /**
   * Stop the current song right away and cancel any load in flight.
   * @param {boolean} scrobble Report the stopped song's play time first.
   */
  _stopCurrentAudio(scrobble = true) {
    ++this._loadGeneration;
    if (scrobble && this._howler && this._currentTrack.name) {
      this._scrobble(this.currentTrack, this._howler.seek());
    }
    clearTimeout(this._cacheTimer);
    this._cloudDecode?.abort();
    this._cloudDecode = null;
    if (this._cloudWav) URL.revokeObjectURL(this._cloudWav);
    this._cloudWav = null;
    Howler.unload();
    this._howler = null;
    this._setPlaying(false);
    this._progress = 0;
    this._pendingSeek = null;
    this._audioRecoveryAttempts = 0;
    this._loading = true;
  }
  /**
   * Show a track the user just picked (with the details the list already
   * has) and stop the current song, before the list and audio are loaded.
   * The desktop UI does the same in RemotePlayer.previewTrack().
   */
  previewTrack(track) {
    if (!track?.id || !track.name) return;
    this._stopCurrentAudio();
    this._currentTrack = JSON.parse(JSON.stringify(track));
    this._playRequested = true;
    setTitle(this._currentTrack);
  }
  /**
   * Load a new list (playlist/album/artist) and play from it. The current
   * song stops immediately instead of playing on while the list downloads.
   */
  _playFetchedList(fetchTrackIDs, sourceID, sourceType, trackID) {
    const request = ++listRequestSeq;
    this._stopCurrentAudio();
    return fetchTrackIDs()
      .then(trackIDs => {
        if (request !== listRequestSeq) return;
        this.replacePlaylist(trackIDs, sourceID, sourceType, trackID);
      })
      .catch(error => {
        if (request !== listRequestSeq) return;
        this._loading = false;
        store.dispatch('showToast', '加载播放列表失败');
        console.debug('[debug][Player.js] list load failed', error);
      });
  }
  /**
   * @returns 是否成功加载音频，并使用加载完成的音频替换了howler实例
   */
  _replaceCurrentTrackAudio(
    track,
    autoplay,
    isCacheNextTrack,
    ifUnplayableThen = UNPLAYABLE_CONDITION.PLAY_NEXT_TRACK
  ) {
    const generation = this._loadGeneration;
    return this._getAudioSource(track).then(async source => {
      if (generation !== this._loadGeneration) return false;
      if (
        isElectron &&
        source &&
        this._playlistSource.type === 'cloudDisk' &&
        (/\.m4a(?:[?#]|$)/i.test(source) || source.startsWith('blob:'))
      ) {
        const controller = new AbortController();
        this._cloudDecode = controller;
        try {
          const { prepareCloudM4a } = await import('@/utils/alac');
          const wav = await prepareCloudM4a(source, controller.signal);
          if (
            generation !== this._loadGeneration ||
            controller.signal.aborted
          ) {
            if (wav) URL.revokeObjectURL(wav);
            return false;
          }
          if (wav) {
            source = wav;
            this._cloudWav = wav;
          }
        } catch (error) {
          if (generation !== this._loadGeneration || controller.signal.aborted)
            return false;
          console.debug('[debug][Player.js] ALAC decode failed', error);
          this._loading = false;
          this._playRequested = false;
          store.dispatch('showToast', '无法播放: 不支持的音频格式');
          return false;
        } finally {
          if (this._cloudDecode === controller) this._cloudDecode = null;
        }
      }
      if (source) {
        let replaced = false;
        if (track.id === this.currentTrackID) {
          // A pause while loading clears _playRequested; honour it.
          this._playAudioSource(source, autoplay && this._playRequested, track);
          replaced = true;
        }
        if (isCacheNextTrack) {
          this._cacheNextTrack();
        }
        return replaced;
      } else {
        this._loading = false;
        store.dispatch('showToast', `无法播放 ${track.name}`);
        switch (ifUnplayableThen) {
          case UNPLAYABLE_CONDITION.PLAY_NEXT_TRACK:
            this._playNextTrack(this.isPersonalFM);
            break;
          case UNPLAYABLE_CONDITION.PLAY_PREV_TRACK:
            this.playPrevTrack();
            break;
          default:
            store.dispatch(
              'showToast',
              `undefined Unplayable condition: ${ifUnplayableThen}`
            );
            break;
        }
        return false;
      }
    });
  }
  _cacheNextTrack() {
    if (this._playlistSource.type === 'cloudDisk') return;
    let nextTrackID = this._isPersonalFM
      ? (this._personalFMNextTrack?.id ?? 0)
      : this._getNextTrack()[0];
    if (!nextTrackID) return;
    if (this._personalFMTrack.id == nextTrackID) return;
    const downloaded = getDownloadedTrack(nextTrackID);
    const prefetch = () =>
      getTrackDetail(nextTrackID)
        .then(data => {
          const track = data?.songs?.[0];
          if (track) return this._getAudioSource(track);
        })
        .catch(() => {});
    if (downloaded && isElectron) {
      // A valid local file needs no network prefetch.
      getExistingLocalTrackPath(nextTrackID).then(path => {
        if (!path) prefetch();
      });
    } else {
      prefetch();
    }
  }
  _loadSelfFromLocalStorage() {
    const player = JSON.parse(localStorage.getItem('player'));
    if (!player) return;
    for (const [key, value] of Object.entries(player)) {
      this[key] = value;
    }
    // Recover if a persisted shuffle list was empty/truncated relative to _list.
    if (
      this._shuffle &&
      Array.isArray(this._list) &&
      this._list.length > 1 &&
      (!Array.isArray(this._shuffledList) ||
        this._shuffledList.length !== this._list.length)
    ) {
      this._shuffleTheList(this.currentTrackID);
      const idx = this._shuffledList.indexOf(this.currentTrackID);
      this._shuffledCurrent = idx >= 0 ? idx : 0;
    }
  }
  _initMediaSession() {
    if ('mediaSession' in navigator) {
      navigator.mediaSession.setActionHandler('play', () => {
        this.play();
      });
      navigator.mediaSession.setActionHandler('pause', () => {
        this.pause();
      });
      navigator.mediaSession.setActionHandler('previoustrack', () => {
        this.playPrevTrack();
      });
      navigator.mediaSession.setActionHandler('nexttrack', () => {
        this._playNextTrack(this.isPersonalFM);
      });
      navigator.mediaSession.setActionHandler('stop', () => {
        this.pause();
      });
      navigator.mediaSession.setActionHandler('seekto', event => {
        this.seek(event.seekTime);
        this._updateMediaSessionPositionState();
      });
      navigator.mediaSession.setActionHandler('seekbackward', event => {
        this.seek(this.seek() - (event.seekOffset || 10));
        this._updateMediaSessionPositionState();
      });
      navigator.mediaSession.setActionHandler('seekforward', event => {
        this.seek(this.seek() + (event.seekOffset || 10));
        this._updateMediaSessionPositionState();
      });
    }
  }
  _updateMediaSessionMetaData(track) {
    if ('mediaSession' in navigator === false) {
      return;
    }
    let artists = track.ar.map(a => a.name);
    const metadata = {
      title: track.name,
      artist: artists.join(','),
      album: track.al.name,
      artwork: [
        {
          src: track.al.picUrl + '?param=224y224',
          type: 'image/jpg',
          sizes: '224x224',
        },
        {
          src: track.al.picUrl + '?param=512y512',
          type: 'image/jpg',
          sizes: '512x512',
        },
      ],
      length: this.currentTrackDuration,
      trackId: this.current,
      url: '/trackid/' + track.id,
    };

    navigator.mediaSession.metadata = new window.MediaMetadata(metadata);
    if (isCreateMpris) {
      this._updateMprisState(track, metadata);
    }
  }
  // OSDLyrics 会检测 Mpris 状态并寻找对应歌词文件，所以要在更新 Mpris 状态之前保证歌词下载完成
  async _updateMprisState(track, metadata) {
    if (!store.state.settings.enableOsdlyricsSupport) {
      return ipcRenderer?.send('metadata', metadata);
    }

    let lyricContent = await getLyric(track.id);

    if (!lyricContent.lrc || !lyricContent.lrc.lyric) {
      return ipcRenderer?.send('metadata', metadata);
    }

    ipcRenderer.send('sendLyrics', {
      track: JSON.parse(JSON.stringify(track)),
      lyrics: lyricContent.lrc.lyric,
    });

    ipcRenderer.once('saveLyricFinished', () => {
      ipcRenderer?.send('metadata', metadata);
    });
  }
  _updateMediaSessionPositionState() {
    if ('mediaSession' in navigator === false) {
      return;
    }
    if ('setPositionState' in navigator.mediaSession) {
      navigator.mediaSession.setPositionState({
        duration: ~~(this.currentTrack.dt / 1000),
        playbackRate: 1.0,
        position: this.seek(),
      });
    }
  }
  _nextTrackCallback() {
    this._scrobble(this._currentTrack, 0, true);
    if (!this.isPersonalFM && this.repeatMode === 'one') {
      this._replaceCurrentTrack(this.currentTrackID);
    } else {
      this._playNextTrack(this.isPersonalFM);
    }
  }
  _loadPersonalFMNextTrack() {
    if (this._personalFMNextLoading) {
      return [false, undefined];
    }
    this._personalFMNextLoading = true;
    return personalFM()
      .then(result => {
        if (!result || !result.data) {
          this._personalFMNextTrack = undefined;
        } else {
          this._personalFMNextTrack = result.data[0];
          this._cacheNextTrack(); // cache next track
        }
        this._personalFMNextLoading = false;
        return [true, this._personalFMNextTrack];
      })
      .catch(() => {
        this._personalFMNextTrack = undefined;
        this._personalFMNextLoading = false;
        return [false, this._personalFMNextTrack];
      });
  }
  _playDiscordPresence(track, seekTime = 0) {
    if (
      !isElectron ||
      store.state.settings.enableDiscordRichPresence === false
    ) {
      return null;
    }
    // Plain copy: the track can be a Vue reactive proxy, which IPC can't clone.
    let copyTrack = JSON.parse(JSON.stringify(track));
    copyTrack.dt -= seekTime * 1000;
    const ipc = getIpcRenderer();
    ipc?.send('playDiscordPresence', copyTrack);
  }
  _pauseDiscordPresence(track) {
    if (
      !isElectron ||
      store.state.settings.enableDiscordRichPresence === false
    ) {
      return null;
    }
    const ipc = getIpcRenderer();
    ipc?.send('pauseDiscordPresence', JSON.parse(JSON.stringify(track)));
  }
  _playNextTrack(isPersonal) {
    if (isPersonal) {
      this.playNextFMTrack();
    } else {
      this.playNextTrack();
    }
  }

  appendTrack(trackID) {
    this.list.append(trackID);
  }
  playNextTrack() {
    // TODO: 切换歌曲时增加加载中的状态
    const [trackID, index] = this._getNextTrack();
    if (trackID === undefined) {
      this._howler?.stop();
      this._setPlaying(false);
      return false;
    }
    let next = index;
    if (index === INDEX_IN_PLAY_NEXT) {
      this._playNextList.shift();
      next = this.current;
    }
    this.current = next;
    this._replaceCurrentTrack(trackID);
    return true;
  }
  async playNextFMTrack() {
    if (this._personalFMLoading) {
      return false;
    }

    this._isPersonalFM = true;
    if (!this._personalFMNextTrack) {
      this._personalFMLoading = true;
      let result = null;
      let retryCount = 5;
      for (; retryCount >= 0; retryCount--) {
        result = await personalFM().catch(() => null);
        if (!result) {
          this._personalFMLoading = false;
          store.dispatch('showToast', 'personal fm timeout');
          return false;
        }
        if (result.data?.length > 0) {
          break;
        } else if (retryCount > 0) {
          await delay(1000);
        }
      }
      this._personalFMLoading = false;

      if (retryCount < 0) {
        let content = '获取私人FM数据时重试次数过多，请手动切换下一首';
        store.dispatch('showToast', content);
        console.log(content);
        return false;
      }
      // 这里只能拿到一条数据
      this._personalFMTrack = result.data[0];
    } else {
      if (this._personalFMNextTrack.id === this._personalFMTrack.id) {
        return false;
      }
      this._personalFMTrack = this._personalFMNextTrack;
    }
    if (this._isPersonalFM) {
      this._replaceCurrentTrack(this._personalFMTrack.id);
    }
    this._loadPersonalFMNextTrack();
    return true;
  }
  playPrevTrack() {
    const [trackID, index] = this._getPrevTrack();
    if (trackID === undefined) return false;
    this.current = index;
    this._replaceCurrentTrack(
      trackID,
      true,
      UNPLAYABLE_CONDITION.PLAY_PREV_TRACK
    );
    return true;
  }
  saveSelfToLocalStorage() {
    let player = {};
    for (let [key, value] of Object.entries(this)) {
      if (excludeSaveKeys.includes(key)) continue;
      player[key] = value;
    }

    localStorage.setItem('player', JSON.stringify(player));
  }

  pause() {
    this._playRequested = false;
    const howler = this._howler;
    if (!howler) {
      this._setPlaying(false);
      return;
    }
    // Update the UI right away; the fade-out only affects what you hear.
    this._setPlaying(false);
    const fade = ++pauseFadeSeq;
    this._pauseFade = fade;
    howler.fade(this.volume, 0, PLAY_PAUSE_FADE_DURATION);

    howler.once('fade', () => {
      // play() during the fade-out cancels the pause.
      if (this._pauseFade !== fade) return;
      this._pauseFade = null;
      // A track change during the fade must not pause the newly-created Howl.
      howler.pause();
      if (this._howler !== howler) return;
      setTitle(null);
      this._pauseDiscordPresence(this._currentTrack);
    });
  }
  play() {
    this._playRequested = true;
    if (!this._howler) return false;
    this._pauseFade = null;
    if (this._howler.playing() && !this._playing) {
      // Resumed while the pause was still fading out: fade back in instead.
      this._howler.fade(
        this._howler.volume(),
        this.volume,
        PLAY_PAUSE_FADE_DURATION
      );
      this._setPlaying(true);
      return;
    }
    if (this._howler.playing()) return;
    if (
      this._howler.state() !== 'loaded' &&
      this._howler._queue?.some(task => task.event === 'play')
    )
      return;

    // Show the pause button right away; buffering a stream before the 'play'
    // event can take a noticeable moment. Load errors reset it (see loaderror).
    this._setPlaying(true);
    this._howler.once('playerror', () => {
      this._playRequested = false;
      this._setPlaying(false);
    });
    this._howler.play();

    this._howler?.once('play', () => {
      this._howler?.fade(0, this.volume, PLAY_PAUSE_FADE_DURATION);

      // 播放时确保开启player.
      // 避免因"忘记设置"导致在播放时播放器不显示的Bug
      this._enabled = true;
      this._setPlaying(true);
      if (this._currentTrack.name) {
        setTitle(this._currentTrack);
      }
      this._playDiscordPresence(this._currentTrack, this.seek());
    });
  }
  playOrPause() {
    // Follow what the button shows: the Howl still reports playing during a
    // pause fade-out, and not yet playing while a requested play buffers.
    const audible = this._howler?.playing() && !this._pauseFade;
    if (this.playing || audible) {
      this.pause();
    } else {
      this.play();
    }
  }
  seek(time = null, sendMpris = true) {
    if (isCreateMpris && sendMpris && time) {
      ipcRenderer?.send('seeked', time);
    }
    if (time !== null) {
      const target = Math.max(
        0,
        Math.min(Number(time) || 0, this.currentTrackDuration)
      );
      if (!this._howler || this._howler.state() !== 'loaded') {
        this._pendingSeek = target;
        this._progress = target;
        this._loading = true;
        const sound = this._howler?._sounds?.[0];
        const media = sound?._node;
        if (sound) {
          sound._seek = target;
          sound._rateSeek = 0;
          sound._ended = false;
        }
        // Once metadata is known, assigning currentTime immediately makes
        // Chromium issue a byte-range request for the destination. Do not wait
        // for Howler's full loaded state first.
        if (media?.readyState >= 1 && Number.isFinite(media.duration)) {
          try {
            media.currentTime = target;
          } catch (error) {
            console.debug('[debug][Player.js] seek deferred', error);
          }
        }
      } else {
        this._howler.seek(target);
        this._progress = target;
      }
      if (this._playing)
        this._playDiscordPresence(this._currentTrack, this.seek(null, false));
    }
    if (this._pendingSeek !== null) return this._pendingSeek;
    return this._howler === null ? this._progress : this._howler.seek();
  }
  mute() {
    if (this.volume === 0) {
      this.volume = this._volumeBeforeMuted;
    } else {
      this._volumeBeforeMuted = this.volume;
      this.volume = 0;
    }
  }
  setOutputDevice() {
    if (this._howler?._sounds.length <= 0 || !this._howler?._sounds[0]._node) {
      return;
    }
    this._howler?._sounds[0]._node.setSinkId(store.state.settings.outputDevice);
  }

  replacePlaylist(
    trackIDs,
    playlistSourceID,
    playlistSourceType,
    autoPlayTrackID = 'first'
  ) {
    this._isPersonalFM = false;
    this.list = trackIDs;
    this.current = 0;
    this._playlistSource = {
      type: playlistSourceType,
      id: playlistSourceID,
    };
    if (this.shuffle) this._shuffleTheList(autoPlayTrackID);
    if (autoPlayTrackID === 'first') {
      this._replaceCurrentTrack(this.list[0]);
    } else {
      this.current = this.list.indexOf(autoPlayTrackID);
      this._replaceCurrentTrack(autoPlayTrackID);
    }
    // Persist the new playlist immediately so quitting soon after switching
    // (or audioWindow.destroy() on quit) cannot drop the updated _list.
    this.saveSelfToLocalStorage();
  }
  playAlbumByID(id, trackID = 'first') {
    return this._playFetchedList(
      () => getAlbum(id).then(data => data.songs.map(t => t.id)),
      id,
      'album',
      trackID
    );
  }
  playPlaylistByID(id, trackID = 'first', noCache = false) {
    console.debug(
      `[debug][Player.js] playPlaylistByID 👉 id:${id} trackID:${trackID} noCache:${noCache}`
    );
    return this._playFetchedList(
      () =>
        getPlaylistDetail(id, noCache).then(data =>
          data.playlist.trackIds.map(t => t.id)
        ),
      id,
      'playlist',
      trackID
    );
  }
  playArtistByID(id, trackID = 'first') {
    return this._playFetchedList(
      () => getArtist(id).then(data => data.hotSongs.map(t => t.id)),
      id,
      'artist',
      trackID
    );
  }
  playTrackOnListByID(id, listName = 'default') {
    if (listName === 'default') {
      this._current = this._list.findIndex(t => t === id);
    }
    this._replaceCurrentTrack(id);
  }
  playIntelligenceListById(id, trackID = 'first', noCache = false) {
    return this._playFetchedList(
      () =>
        getPlaylistDetail(id, noCache).then(data => {
          const randomId = Math.floor(
            Math.random() * data.playlist.trackIds.length
          );
          const songId = data.playlist.trackIds[randomId].id;
          return intelligencePlaylist({ id: songId, pid: id }).then(result =>
            result.data.map(t => t.id)
          );
        }),
      id,
      'intelligence',
      trackID
    );
  }
  /**
   * Switch the current queue into intelligence (心动) mode without stopping
   * or restarting the currently playing track.
   */
  async enterIntelligenceMode(id, seedTrackID = this.currentTrackID) {
    const songId = seedTrackID || this.currentTrackID;
    if (!id || !songId) return false;
    this._isPersonalFM = false;
    this._shuffle = false;
    this._repeatMode = 'on';
    this._playlistSource = { type: 'intelligence', id };
    const result = await intelligencePlaylist({ id: songId, pid: id });
    const ids = (result?.data || [])
      .map(t => t.id)
      .filter(tid => tid && tid !== songId);
    if (!ids.length) return false;
    this.list = [songId, ...ids];
    this.current = 0;
    this.saveSelfToLocalStorage();
    return true;
  }
  addTrackToPlayNext(trackID, playNow = false) {
    this._playNextList.push(trackID);
    if (playNow) {
      this.playNextTrack();
    }
  }
  playPersonalFM() {
    this._isPersonalFM = true;
    if (this.currentTrackID !== this._personalFMTrack.id) {
      this._replaceCurrentTrack(this._personalFMTrack.id, true);
    } else {
      this.playOrPause();
    }
  }
  async moveToFMTrash() {
    this._isPersonalFM = true;
    let id = this._personalFMTrack.id;
    if (await this.playNextFMTrack()) {
      fmTrash(id);
    }
  }

  sendSelfToIpcMain() {
    if (!isElectron) return false;
    let liked = store.state.liked.songs.includes(this.currentTrack.id);
    const ipc = getIpcRenderer();
    ipc?.send('player', {
      playing: this.playing,
      likedCurrentTrack: liked,
    });
    setTrayLikeState(liked);
  }

  switchRepeatMode() {
    if (this._repeatMode === 'on') {
      this.repeatMode = 'one';
    } else if (this._repeatMode === 'one') {
      this.repeatMode = 'off';
    } else {
      this.repeatMode = 'on';
    }
    if (isCreateMpris) {
      ipcRenderer?.send('switchRepeatMode', this.repeatMode);
    }
  }
  switchShuffle() {
    this.shuffle = !this.shuffle;
    if (isCreateMpris) {
      ipcRenderer?.send('switchShuffle', this.shuffle);
    }
  }
  switchReversed() {
    this.reversed = !this.reversed;
  }

  clearPlayNextList() {
    this._playNextList = [];
  }
  removeTrackFromQueue(index) {
    this._playNextList.splice(index, 1);
  }
}
