<template>
  <div v-show="show" class="search">
    <h1>
      <span>{{ $t('search.searchFor') }} {{ typeNameTable[type] }}</span> "{{
        keywords
      }}"
    </h1>

    <div v-if="type === 'artists'">
      <CoverRow type="artist" :items="result" :column-number="6" />
    </div>
    <div v-if="type === 'albums'">
      <CoverRow
        type="album"
        :items="result"
        sub-text="artist"
        sub-text-font-size="14px"
      />
    </div>
    <div v-if="type === 'tracks'">
      <TrackList
        :tracks="result"
        type="playlist"
        dbclick-track-func="playAList"
      />
    </div>
    <div v-if="type === 'musicVideos'">
      <MvRow :mvs="result" />
    </div>
    <div v-if="type === 'playlists'">
      <CoverRow type="playlist" :items="result" sub-text="title" />
    </div>

    <div class="load-more">
      <ButtonTwoTone v-show="hasMore" color="grey" @click="fetchData">{{
        $t('explore.loadMore')
      }}</ButtonTwoTone>
    </div>
  </div>
</template>

<script>
import { getTrackDetail } from '@/api/track';
import { search } from '@/api/others';
import { parseNeteaseInput } from '@/utils/neteaseLink';
import locale from '@/locale';
import { camelCase } from 'change-case';
import NProgress from 'nprogress';

import TrackList from '@/components/TrackList.vue';
import MvRow from '@/components/MvRow.vue';
import CoverRow from '@/components/CoverRow.vue';
import ButtonTwoTone from '@/components/ButtonTwoTone.vue';

export default {
  name: 'Search',
  components: {
    TrackList,
    MvRow,
    CoverRow,
    ButtonTwoTone,
  },
  data() {
    return { show: false, result: [], hasMore: true };
  },
  computed: {
    keywords() {
      return this.$route.params.keywords;
    },
    type() {
      return camelCase(this.$route.params.type);
    },
    typeNameTable() {
      return {
        musicVideos: locale.t('search.mv'),
        tracks: locale.t('search.song'),
        albums: locale.t('search.album'),
        artists: locale.t('search.artist'),
        playlists: locale.t('search.playlist'),
      };
    },
  },
  created() {
    this.fetchData();
  },
  methods: {
    fetchData() {
      const typeTable = {
        musicVideos: 1004,
        tracks: 1,
        albums: 10,
        artists: 100,
        playlists: 1000,
      };
      const isFirstTracksPage =
        this.type === 'tracks' && this.result.length === 0;
      const parsed = isFirstTracksPage
        ? parseNeteaseInput(this.keywords)
        : null;
      const idTrackPromise =
        parsed && parsed.type === 'song'
          ? getTrackDetail(String(parsed.id))
              .then(data => data?.songs?.[0] ?? null)
              .catch(() => null)
          : Promise.resolve(null);

      return Promise.all([
        search({
          keywords: this.keywords,
          type: typeTable[this.type],
          offset: this.result.length,
        }).catch(err => {
          const msg = err?.response?.data?.msg || err?.response?.data?.message;
          if (msg) this.$store.dispatch('showToast', msg);
          return null;
        }),
        idTrackPromise,
      ]).then(([result, idTrack]) => {
        const payload = result?.result;
        if (!payload) {
          if (idTrack) {
            this.result = [idTrack];
          }
          this.hasMore = false;
          NProgress.done();
          this.show = true;
          return;
        }
        this.hasMore = payload.hasMore ?? true;
        switch (this.type) {
          case 'musicVideos':
            this.result.push(...(payload.mvs ?? []));
            if ((payload.mvCount ?? 0) <= this.result.length) {
              this.hasMore = false;
            }
            break;
          case 'artists':
            this.result.push(...(payload.artists ?? []));
            break;
          case 'albums':
            this.result.push(...(payload.albums ?? []));
            if ((payload.albumCount ?? 0) <= this.result.length) {
              this.hasMore = false;
            }
            break;
          case 'tracks': {
            const songs = payload.songs ?? [];
            if (idTrack) {
              const rest = songs.filter(t => t.id !== idTrack.id);
              this.result = [idTrack, ...rest];
            } else {
              this.result.push(...songs);
            }
            this.getTracksDetail();
            break;
          }
          case 'playlists':
            this.result.push(...(payload.playlists ?? []));
            break;
        }
        NProgress.done();
        this.show = true;
      });
    },
    getTracksDetail() {
      const trackIDs = this.result.map(t => t.id);
      if (trackIDs.length === 0) return;
      getTrackDetail(trackIDs.join(','))
        .then(result => {
          if (result?.songs) this.result = result.songs;
        })
        .catch(() => {});
    },
  },
};
</script>

<style lang="scss" scoped>
h1 {
  margin-top: 32px;
  margin-bottom: 28px;
  color: var(--color-text);
  span {
    opacity: 0.58;
  }
}
.load-more {
  display: flex;
  justify-content: center;
  margin-top: 32px;
}

.button.more {
  .svg-icon {
    height: 24px;
    width: 24px;
  }
}
</style>
