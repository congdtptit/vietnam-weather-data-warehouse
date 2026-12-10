import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { useEffect, useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { THEME } from '../config';
import type { HourlyForecastResponse, HourlyPoint } from '../types/weather';
import {
  buildPlan, DEFAULT_PROFILE, formatLocal, PROFILE_KEY, validProfile,
} from '../services/activityPlanner';
import type { Candidate, Conditions, Feedback, Profile, Transport } from '../services/activityPlanner';
import { apparentTemperatureC, heatIndexC } from '../services/thermalComfort';

import { glass } from '../components/glass';
const FEEDBACK_KEY = 'weather.activity.feedback.v1';
const RECENT_KEY = 'weather.activity.recent.v1';
const ACTIVITY = { run: 'Chạy bộ', laundry: 'Phơi quần áo', picnic: 'Đi chơi ngoài trời' };
const TRANSPORT: Record<Transport, string> = {
  motorbike: 'Xe máy', walk: 'Đi bộ', car: 'Ô tô', bus: 'Xe buýt',
};
const OCCUPATION = {
  student: 'Đi học', office: 'Đi làm', outdoor: 'Làm việc ngoài trời', other: 'Lịch cá nhân',
};
const WARNINGS: Record<string, string> = {
  weather_exclusion: 'Điều kiện vượt ngưỡng xếp lịch ngoài trời của app.',
  rain: 'Có khả năng mưa trong khung giờ này.',
  gust: 'Có gió giật đáng lưu ý.',
  heat: 'Nhiệt độ cao trong một phần khung giờ.',
  sun: 'Nắng mạnh trong một phần khung giờ.',
  missing_extended_weather: 'Thiếu dự báo gió hoặc bức xạ cho khung giờ này.',
};
const RESPONSES: [Feedback, string][] = [
  ['suitable', 'Phù hợp'], ['too_hot', 'Quá nóng'], ['too_cold', 'Quá lạnh'],
  ['too_windy', 'Gió mạnh'], ['unsuitable', 'Không phù hợp'],
];

interface RecommendationRecord {
  id: string;
  item: Candidate;
  locationCode: string;
  forecastOrigin: string;
  modelVersion: string;
  activityModelVersion: string | null;
  heatPreference: Profile['heat'];
}

function Chip({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress}
      style={[styles.chip, selected && styles.selected]}>
      <Text style={[styles.chipText, selected && styles.selectedText]}>{label}</Text>
    </Pressable>
  );
}

function conditionText(c: Conditions): string {
  const parts = [
    `TB ${c.temperature.toFixed(1)}°C · cao nhất ${c.maxTemperature.toFixed(1)}°C`,
    `Ẩm ${Math.round(c.humidity)}% · xác suất mưa cao nhất ${Math.round(c.rainProbability * 100)}%`,
  ];
  if (c.windMs !== null) parts.push(`Gió ${(c.windMs * 3.6).toFixed(0)} km/h`);
  if (c.gustMs !== null) parts.push(`Gió giật ${(c.gustMs * 3.6).toFixed(0)} km/h`);
  if (c.shortwave !== null) parts.push(`Bức xạ mặt trời TB ${Math.round(c.shortwave)} W/m²`);
  return parts.join(' · ');
}

function activityAdvice(candidate: Candidate, profile: Profile): string {
  const c = candidate.conditions;
  if (candidate.activity === 'laundry') {
    const reason = c.shortwave === null
      ? 'Khung giờ được xếp theo độ ẩm và mưa dự báo.'
      : 'Khung giờ được xếp theo nắng, gió, độ ẩm và mưa dự báo.';
    const action = c.rainProbability >= 0.3 || c.rainMm >= 0.2
      ? 'Ưu tiên chỗ có mái che và kiểm tra lại trước khi phơi.'
      : 'Bạn có thời gian thu đồ trước khi vướng lịch đi học hoặc đi làm.';
    return reason + ' ' + action;
  }
  if (candidate.activity === 'picnic') {
    const expected = 'Gợi ý chọn theo nhiệt độ, nắng, gió và khả năng mưa trong toàn bộ buổi đi chơi.';
    return expected + (c.rainProbability >= 0.3
      ? ' Chuẩn bị phương án có mái che nếu mưa đến sớm hơn dự kiến.'
      : ' Xem lại dự báo trước khi xuất phát nếu địa điểm ít chỗ trú.');
  }
  const preferred = { cool: 22, neutral: 25, warm: 28 }[profile.heat];
  const limit = profile.preferredMaxC ?? preferred + 3;
  const preference = profile.preferredMinC !== undefined && profile.preferredMaxC !== undefined
    ? `khoảng ${profile.preferredMinC}–${profile.preferredMaxC}°C`
    : `mức ${preferred}°C`;
  const reasons = [`Giờ này khớp lịch rảnh, với nhiệt độ được so với ${preference} bạn thích.`];
  if (c.rainProbability >= 0.3) reasons.push('Khả năng mưa vẫn đáng lưu ý. Có thể chuyển sang tập trong nhà.');
  if (c.temperature > limit) reasons.push('Trời vẫn ấm hơn mức bạn thích. Cân nhắc đổi giờ nếu lịch linh hoạt.');
  if ((c.shortwave ?? 0) >= 400) reasons.push('Có thể chọn tuyến nhiều bóng râm nếu muốn tránh nắng trực tiếp.');
  return reasons.join(' ');
}

function weatherSummary(points: HourlyPoint[], profile: Profile): string {
  if (!points.length) return '';
  const hottest = points.reduce((best, point) => point.temperature_c > best.temperature_c ? point : best);
  const wettest = points.reduce((best, point) => point.rain_probability > best.rain_probability ? point : best);
  const low = Math.min(...points.map(point => point.temperature_c));
  const preferred = profile.preferredMaxC ?? { cool: 24, neutral: 27, warm: 30 }[profile.heat];
  const clothing = hottest.temperature_c > preferred
    ? 'Ưu tiên đồ thoáng nếu ra ngoài vào giờ nóng nhất.'
    : low < (profile.preferredMinC ?? 20)
      ? 'Có thể mang thêm áo mỏng nếu đi vào giờ mát.'
      : 'Chọn trang phục theo mức nhiệt bạn thấy dễ chịu.';
  return `Nhiệt độ ${low.toFixed(0)}–${hottest.temperature_c.toFixed(0)}°C, cao nhất khoảng ${formatLocal(Date.parse(hottest.target_utc))}. Xác suất mưa cao nhất ${Math.round(wettest.rain_probability * 100)}% lúc ${formatLocal(Date.parse(wettest.target_utc))}. ${clothing}`;
}

function commuteAdvice(c: Conditions, transport: Transport): string {
  if (c.rainProbability >= 0.3 || c.rainMm >= 0.2) {
    return {
      motorbike: 'Chuẩn bị áo mưa trước khi đi và dự phòng thời gian di chuyển.',
      walk: 'Mang ô; nếu linh hoạt, chọn tuyến có mái che.',
      bus: 'Mang áo mưa hoặc ô cho đoạn đi bộ đến điểm dừng.',
      car: 'Dự phòng thêm thời gian cho chuyến đi khi trời mưa.',
    }[transport];
  }
  if (c.gustMs !== null && c.gustMs >= 8 && (transport === 'walk' || transport === 'motorbike')) {
    return 'Dự báo có gió giật. Kiểm tra lại trước khi ra ngoài.';
  }
  return 'Nguy cơ mưa trong giờ xuất phát thấp hơn ngưỡng nhắc chuẩn bị áo mưa.';
}

export function ActivityScreen({ forecast, profileOpenKey = 0, onProfileOpened }: {
  forecast: HourlyForecastResponse | null;
  profileOpenKey?: number;
  onProfileOpened?: () => void;
}) {
  const { width } = useWindowDimensions();
  const twoColumns = Platform.OS === 'web' && width >= 960;
  const [profile, setProfile] = useState<Profile>(DEFAULT_PROFILE);
  const [profileReady, setProfileReady] = useState(false);
  const [draft, setDraft] = useState<Profile>(DEFAULT_PROFILE);
  const [editing, setEditing] = useState(false);
  const [editorTab, setEditorTab] = useState<'schedule' | 'comfort' | 'activities'>('schedule');
  const [showHours, setShowHours] = useState(false);
  const [message, setMessage] = useState('');
  const [rated, setRated] = useState<Record<string, Feedback>>({});
  const [recent, setRecent] = useState<RecommendationRecord[]>([]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (profileOpenKey && profileReady) {
      setDraft(profile);
      setEditing(true);
      onProfileOpened?.();
    }
  }, [profileOpenKey, profileReady, profile, onProfileOpened]);

  useEffect(() => {
    void AsyncStorage.getItem(PROFILE_KEY).then(value => {
      if (!value) return;
      const saved: Profile = { ...DEFAULT_PROFILE, ...JSON.parse(value) };
      if (validProfile(saved)) {
        setProfile(saved);
        setDraft(saved);
      }
    }).catch(() => setMessage('Không đọc được hồ sơ đã lưu.'))
      .finally(() => setProfileReady(true));
    void AsyncStorage.getItem(FEEDBACK_KEY).then(value => {
      if (!value) return;
      const records: { id: string; rating: Feedback }[] = JSON.parse(value);
      setRated(Object.fromEntries(records.map(({ id, rating }) => [id, rating])));
    }).catch(() => setMessage('Không đọc được phản hồi đã lưu.'));
    void AsyncStorage.getItem(RECENT_KEY).then(value => {
      if (value) setRecent(JSON.parse(value));
    }).catch(() => setMessage('Không đọc được các gợi ý đã lưu.'));
  }, []);

  const plan = useMemo<ReturnType<typeof buildPlan>>(() => {
    if (!forecast || !profileReady) return { suggestions: [], commutes: [], alternatives: {}, returnAlternatives: [] };
    const origin = Date.parse(forecast.origin_utc);
    const earliest = forecast.data_mode === 'realtime_open_meteo' ? Math.max(origin, Date.now()) : origin;
    return buildPlan(forecast.horizons, profile, earliest);
  }, [forecast, profile, profileReady]);

  const recommendations = useMemo<RecommendationRecord[]>(() => {
    if (!forecast) return [];
    const locationCode = forecast.location.location_code;
    return plan.suggestions.map(item => ({
      id: [locationCode, forecast.origin_utc, item.activity, item.start, item.end].join('|'),
      item,
      locationCode,
      forecastOrigin: forecast.origin_utc,
      modelVersion: forecast.model_version,
      activityModelVersion: forecast.activity_weather_model?.version ?? null,
      heatPreference: profile.heat,
    }));
  }, [forecast, plan, profile.heat]);

  useEffect(() => {
    if (!recommendations.length || forecast?.data_mode !== 'realtime_open_meteo') return;
    void AsyncStorage.getItem(RECENT_KEY).then(async value => {
      const prior: RecommendationRecord[] = JSON.parse(value ?? '[]');
      const unique = new Map([...prior, ...recommendations].map(record => [record.id, record]));
      const saved = [...unique.values()].sort((a, b) => b.item.end - a.item.end).slice(0, 20);
      await AsyncStorage.setItem(RECENT_KEY, JSON.stringify(saved));
      setRecent(saved);
    }).catch(() => setMessage('Không lưu được các gợi ý gần đây.'));
  }, [recommendations, forecast?.data_mode]);

  async function saveProfile() {
    if (!validProfile(draft)) {
      setMessage('Kiểm tra giờ theo định dạng HH:mm, thứ tự khung giờ và khoảng nhiệt độ đã nhập.');
      return;
    }
    try {
      await AsyncStorage.setItem(PROFILE_KEY, JSON.stringify(draft));
      setProfile(draft);
      setEditing(false);
      setMessage('');
    } catch {
      setMessage('Không lưu được hồ sơ trên thiết bị.');
    }
  }

  async function saveFeedback(recommendation: RecommendationRecord, rating: Feedback) {
    if (submitting) return;
    setSubmitting(true);
    try {
      const previous = JSON.parse((await AsyncStorage.getItem(FEEDBACK_KEY)) ?? '[]');
      const { item, ...metadata } = recommendation;
      const record = {
        ...metadata, rating, activity: item.activity,
        start: new Date(item.start).toISOString(), end: new Date(item.end).toISOString(),
        conditions: item.conditions,
        feedbackTiming: Date.now() < item.end ? 'before_or_during' : 'after',
        recordedAt: new Date().toISOString(),
      };
      await AsyncStorage.setItem(FEEDBACK_KEY, JSON.stringify([
        ...previous.filter((entry: { id: string }) => entry.id !== record.id), record,
      ]));
      setRated(current => ({ ...current, [record.id]: rating }));
      setMessage('');
    } catch {
      setMessage('Không lưu được phản hồi trên thiết bị.');
    } finally {
      setSubmitting(false);
    }
  }

  function feedbackButtons(record: RecommendationRecord) {
    return <>
      <View style={styles.row}>
        {RESPONSES.map(([value, label]) => <Chip key={value} label={label}
          selected={rated[record.id] === value}
          onPress={() => void saveFeedback(record, value)} />)}
      </View>
      {rated[record.id] && <Text style={styles.secondary}>Đã lưu phản hồi trên thiết bị.</Text>}
    </>;
  }

  const timeline = [
    ...recommendations.map(record => ({ item: record.item, record, kind: 'activity' as const })),
    ...plan.commutes.map(item => ({ item, kind: 'commute' as const })),
  ].sort((a, b) => a.item.start - b.item.start);
  const missingActivities = (['run', 'laundry', 'picnic'] as const)
    .filter(activity => profile[activity] && !plan.suggestions.some(item => item.activity === activity));

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <View style={[styles.layout, twoColumns && styles.wideLayout]}>
      <View style={twoColumns ? styles.profileColumn : styles.column}>
      <View style={styles.banner}>
        <Text style={styles.title}>Kế hoạch theo thời tiết</Text>
        <Text style={styles.secondary}>{forecast
          ? forecast.location.location_name + (forecast.data_mode === 'realtime_open_meteo' ? ' · 24 giờ tới' : ' · Dữ liệu lịch sử')
          : 'Chờ dữ liệu dự báo theo giờ'}</Text>
        {forecast && <Text style={styles.advice}>{weatherSummary(forecast.horizons, profile)}</Text>}
      </View>

      <View style={styles.card}>
        <View style={styles.header}>
          <Text style={styles.heading}>Hồ sơ của bạn</Text>
          <Pressable accessibilityRole="button" disabled={!profileReady} onPress={() => {
            setDraft(profile);
            setEditing(!editing);
            setMessage('');
          }}>
            <Text style={styles.link}>{editing ? 'Đóng' : 'Chỉnh sửa'}</Text>
          </Pressable>
        </View>
        <Text style={styles.secondary}>
          {OCCUPATION[profile.occupation ?? 'other']} · {TRANSPORT[profile.transport]} · Đi {profile.departure} · Về {profile.returnAt}
        </Text>
        {editing && <>
          <View style={styles.row}>
            {(['schedule', 'comfort', 'activities'] as const).map((section, index) =>
              <Chip key={section} label={['Lịch và phương tiện', 'Sở thích', 'Hoạt động'][index]}
                selected={editorTab === section} onPress={() => setEditorTab(section)} />)}
          </View>
          {editorTab === 'schedule' && <View style={styles.editorGroup}>
          <View style={styles.row}>
            <View style={styles.timeField}>
              <Text style={styles.label}>Giờ đi</Text>
              <TextInput accessibilityLabel="Giờ đi" maxLength={5} placeholder="07:00"
                placeholderTextColor={THEME.textMuted} value={draft.departure} style={styles.input}
                onChangeText={departure => setDraft({ ...draft, departure })} />
            </View>
            <View style={styles.timeField}>
              <Text style={styles.label}>Giờ về</Text>
              <TextInput accessibilityLabel="Giờ về" maxLength={5} placeholder="17:00"
                placeholderTextColor={THEME.textMuted} value={draft.returnAt} style={styles.input}
                onChangeText={returnAt => setDraft({ ...draft, returnAt })} />
            </View>
          </View>
          <Text style={styles.label}>Phương tiện</Text>
          <View style={styles.row}>
            {(Object.keys(TRANSPORT) as Transport[]).map(transport =>
              <Chip key={transport} label={TRANSPORT[transport]} selected={draft.transport === transport}
                onPress={() => setDraft({ ...draft, transport })} />)}
          </View>
          <Text style={styles.label}>Lịch thường ngày</Text>
          <View style={styles.row}>
            {(Object.keys(OCCUPATION) as (keyof typeof OCCUPATION)[]).map(occupation =>
              <Chip key={occupation} label={OCCUPATION[occupation]} selected={draft.occupation === occupation}
                onPress={() => setDraft({ ...draft, occupation })} />)}
          </View>
          <Text style={styles.label}>Thời lượng mỗi lượt di chuyển</Text>
          <View style={styles.row}>
            {[15, 30, 45, 60, 90].map(commuteMinutes =>
              <Chip key={commuteMinutes} label={`${commuteMinutes} phút`} selected={(draft.commuteMinutes ?? 60) === commuteMinutes}
                onPress={() => setDraft({ ...draft, commuteMinutes })} />)}
            <Chip label="Có thể về muộn hơn" selected={Boolean(draft.flexibleReturn)}
              onPress={() => setDraft({ ...draft, flexibleReturn: !draft.flexibleReturn })} />
          </View>
          </View>}
          {editorTab === 'comfort' && <View style={styles.editorGroup}>
          <Text style={styles.label}>Bạn thích chạy khi trời</Text>
          <View style={styles.row}>
            {(['cool', 'neutral', 'warm'] as const).map((heat, index) =>
              <Chip key={heat} label={['Mát', 'Vừa phải', 'Ấm'][index]} selected={draft.heat === heat}
                onPress={() => setDraft({ ...draft, heat })} />)}
          </View>
          <View style={styles.row}>
            <View style={styles.timeField}>
              <Text style={styles.label}>Nhiệt độ thích từ (°C)</Text>
              <TextInput accessibilityLabel="Nhiệt độ yêu thích tối thiểu" keyboardType="number-pad" maxLength={2}
                placeholder="20" placeholderTextColor={THEME.textMuted} style={styles.input}
                value={draft.preferredMinC?.toString() ?? ''}
                onChangeText={value => setDraft({ ...draft, preferredMinC: value.trim() ? Number(value) : undefined })} />
            </View>
            <View style={styles.timeField}>
              <Text style={styles.label}>Đến (°C)</Text>
              <TextInput accessibilityLabel="Nhiệt độ yêu thích tối đa" keyboardType="number-pad" maxLength={2}
                placeholder="28" placeholderTextColor={THEME.textMuted} style={styles.input}
                value={draft.preferredMaxC?.toString() ?? ''}
                onChangeText={value => setDraft({ ...draft, preferredMaxC: value.trim() ? Number(value) : undefined })} />
            </View>
          </View>
          <Text style={styles.label}>Chấp nhận mưa nhẹ</Text>
          <View style={styles.row}>
            {(['low', 'normal', 'high'] as const).map((rainTolerance, index) =>
              <Chip key={rainTolerance} label={['Ít', 'Vừa phải', 'Nhiều'][index]}
                selected={(draft.rainTolerance ?? 'normal') === rainTolerance}
                onPress={() => setDraft({ ...draft, rainTolerance })} />)}
          </View>
          </View>}
          {editorTab === 'activities' && <View style={styles.editorGroup}>
          <View style={styles.row}>
            <View style={styles.timeField}>
              <Text style={styles.label}>Giờ rảnh sớm nhất</Text>
              <TextInput accessibilityLabel="Giờ rảnh sớm nhất" maxLength={5} placeholder="05:00"
                placeholderTextColor={THEME.textMuted} value={draft.freeFrom ?? ''} style={styles.input}
                onChangeText={value => setDraft({ ...draft, freeFrom: value || undefined })} />
            </View>
            <View style={styles.timeField}>
              <Text style={styles.label}>Giờ rảnh muộn nhất</Text>
              <TextInput accessibilityLabel="Giờ rảnh muộn nhất" maxLength={5} placeholder="21:00"
                placeholderTextColor={THEME.textMuted} value={draft.freeUntil ?? ''} style={styles.input}
                onChangeText={value => setDraft({ ...draft, freeUntil: value || undefined })} />
            </View>
          </View>
          <Text style={styles.label}>Hoạt động và thời lượng</Text>
          <View style={styles.row}>
            <Chip label="Chạy bộ" selected={draft.run} onPress={() => setDraft({ ...draft, run: !draft.run })} />
            <Chip label="Phơi đồ" selected={draft.laundry} onPress={() => setDraft({ ...draft, laundry: !draft.laundry })} />
            <Chip label="Đi chơi" selected={Boolean(draft.picnic)} onPress={() => setDraft({ ...draft, picnic: !draft.picnic })} />
          </View>
          {draft.run && <View style={styles.row}>
            {[30, 45, 60, 90].map(runMinutes => <Chip key={runMinutes} label={`Chạy ${runMinutes} phút`}
              selected={draft.runMinutes === runMinutes} onPress={() => setDraft({ ...draft, runMinutes })} />)}
          </View>}
          {draft.laundry && <View style={styles.row}>
            {[60, 120, 180, 240].map(laundryMinutes => <Chip key={laundryMinutes} label={`Phơi ${laundryMinutes / 60} giờ`}
              selected={draft.laundryMinutes === laundryMinutes} onPress={() => setDraft({ ...draft, laundryMinutes })} />)}
          </View>}
          {draft.picnic && <View style={styles.row}>
            {[60, 120, 180].map(picnicMinutes => <Chip key={picnicMinutes} label={`Chơi ${picnicMinutes / 60} giờ`}
              selected={(draft.picnicMinutes ?? 120) === picnicMinutes}
              onPress={() => setDraft({ ...draft, picnicMinutes })} />)}
          </View>}
          {(['run', 'laundry', 'picnic'] as const).filter(activity => draft[activity]).map(activity => {
            const settings = draft.activityPreferences?.[activity];
            const update = (values: typeof settings) => setDraft({
              ...draft,
              activityPreferences: { ...draft.activityPreferences, [activity]: { ...settings, ...values } },
            });
            return <View key={activity} style={styles.preference}>
              <Text style={styles.label}>{ACTIVITY[activity]}</Text>
              <View style={styles.row}>
                {(['low', 'normal', 'high'] as const).map((priority, index) =>
                  <Chip key={priority} label={['Ưu tiên thấp', 'Bình thường', 'Ưu tiên cao'][index]}
                    selected={(settings?.priority ?? 'normal') === priority}
                    onPress={() => update({ priority })} />)}
                <Chip label="Giờ bắt đầu linh hoạt" selected={settings?.flexible ?? true}
                  onPress={() => update({ flexible: !(settings?.flexible ?? true) })} />
              </View>
              <View style={styles.row}>
                <View style={styles.timeField}>
                  <Text style={styles.label}>Sớm nhất</Text>
                  <TextInput accessibilityLabel={ACTIVITY[activity] + ' sớm nhất'}
                    style={styles.input} maxLength={5} value={settings?.earliest ?? ''}
                    onChangeText={value => update({ earliest: value || undefined })} />
                </View>
                <View style={styles.timeField}>
                  <Text style={styles.label}>Xong trước</Text>
                  <TextInput accessibilityLabel={ACTIVITY[activity] + ' xong trước'}
                    style={styles.input} maxLength={5} value={settings?.latest ?? ''}
                    onChangeText={value => update({ latest: value || undefined })} />
                </View>
              </View>
            </View>;
          })}
          </View>}
          <Pressable accessibilityRole="button" style={styles.save} onPress={() => void saveProfile()}>
            <Text style={styles.saveText}>Lưu và cập nhật kế hoạch</Text>
          </Pressable>
        </>}
      </View>

      {message ? <Text accessibilityLiveRegion="polite" style={styles.secondary}>{message}</Text> : null}
      </View>
      <View style={styles.column}>
      {forecast && profileReady && <>
        <Text style={styles.heading}>Lịch đề xuất</Text>
        <Text style={styles.secondary}>
          {forecast.data_mode === 'realtime_open_meteo' ? 'Mốc dự báo ' : 'Dữ liệu lịch sử từ '}
          {forecast.origin_local} · Giờ Việt Nam
        </Text>
        <Text style={styles.secondary}>{forecast.activity_weather_model
          ? 'Gió, gió giật và bức xạ mặt trời · ' + forecast.activity_weather_model.name + ' ' + forecast.activity_weather_model.version
          : 'Xếp lịch theo dự báo mưa, nhiệt độ và độ ẩm.'}</Text>
        {timeline.map(entry => {
          const item = entry.item;
          const name = entry.kind === 'activity'
            ? ACTIVITY[entry.item.activity]
            : entry.item.label === 'departure' ? 'Giờ đi' : 'Giờ về';
          return <View style={styles.card} key={`${name}-${item.start}`}>
            <View style={styles.header}>
              <Text style={styles.heading}>{name}</Text>
              <Text style={styles.time}>{entry.kind === 'activity'
                ? `${formatLocal(item.start)} – ${formatLocal(item.end)}` : formatLocal(item.start)}</Text>
            </View>
            <Text style={styles.secondary}>{conditionText(item.conditions)}</Text>
            <Text style={styles.secondary}>Mức phù hợp với lịch của bạn · {item.score.toFixed(0)}/100</Text>
            <View style={styles.scoreTrack}>
              <View style={[styles.scoreFill, { width: `${item.score}%` }]} />
            </View>
            {item.warnings.map(warning => <Text key={warning} style={styles.warning}>{WARNINGS[warning] ?? warning}</Text>)}
            <Text style={styles.advice}>{entry.kind === 'activity'
              ? activityAdvice(entry.item, profile) : commuteAdvice(item.conditions, profile.transport)}</Text>
            {entry.kind === 'activity' && (plan.alternatives[entry.item.activity] ?? []).map(option =>
              <Text key={option.start} style={styles.secondary}>
                Phương án khác · {formatLocal(option.start)} – {formatLocal(option.end)} · {option.score.toFixed(0)}/100
              </Text>)}
            {entry.kind === 'commute' && entry.item.label === 'return' &&
              plan.returnAlternatives.filter(option => option.start > entry.item.start &&
                option.start - entry.item.start <= 2 * 60 * 60_000).map(option =>
                <Text key={option.start} style={styles.secondary}>
                  Có thể về lúc {formatLocal(option.start)} · {conditionText(option.conditions)}
                </Text>)}
            {entry.kind === 'activity' && forecast.data_mode === 'realtime_open_meteo' && <>
              <Text style={styles.label}>{Date.now() < item.end
                ? 'Bạn thấy khung giờ này thế nào?'
                : 'Điều kiện thực tế sau khi bạn thực hiện'}</Text>
              {feedbackButtons(entry.record)}
            </>}
          </View>;
        })}
        {missingActivities.length > 0 && <Text style={styles.secondary}>
          Chưa tìm được khung giờ phù hợp cho {missingActivities.map(item => ACTIVITY[item].toLowerCase()).join(', ')}. Bạn có thể giảm thời lượng, chỉnh giờ rảnh hoặc chọn hoạt động trong nhà.
        </Text>}
        <Text style={styles.secondary}>Mức phù hợp dùng để so sánh các khung giờ. Hãy kiểm tra dự báo trước khi đi.</Text>
        <Pressable accessibilityRole="button" onPress={() => setShowHours(!showHours)}>
          <Text style={styles.link}>{showHours ? 'Ẩn dự báo theo giờ' : 'Xem dự báo 24 giờ'}</Text>
        </Pressable>
        {showHours && forecast.horizons.map(point => {
          const feelsLike = apparentTemperatureC(point);
          const heatIndex = heatIndexC(point.temperature_c, point.humidity_percent);
          const facts = [
            `${point.temperature_c}°C · Ẩm ${point.humidity_percent}%`,
            `Mưa ${Math.round(point.rain_probability * 100)}% · ${point.precipitation_mm} mm`,
            point.wind_speed_ms === undefined ? '' : `Gió ${(point.wind_speed_ms * 3.6).toFixed(0)} km/h`,
            point.wind_gusts_ms === undefined ? '' : `Gió giật ${(point.wind_gusts_ms * 3.6).toFixed(0)} km/h`,
            point.shortwave_radiation_wm2 === undefined ? '' : `Bức xạ mặt trời ${point.shortwave_radiation_wm2.toFixed(0)} W/m²`,
            feelsLike === null ? '' : `Cảm nhận trong bóng râm ${feelsLike.toFixed(1)}°C`,
            heatIndex === null ? '' : `Heat Index ${heatIndex.toFixed(1)}°C`,
          ];
          return <View style={styles.card} key={point.target_utc}>
            <Text style={styles.time}>{formatLocal(Date.parse(point.target_utc))}</Text>
            <Text style={styles.secondary}>{facts.filter(Boolean).join(' · ')}</Text>
          </View>;
        })}
      </>}
      {recent.filter(record => record.item.end < Date.now()).slice(0, 3).map(record =>
        <View style={styles.card} key={record.id}>
          <Text style={styles.label}>{ACTIVITY[record.item.activity]} đã qua · {formatLocal(record.item.start)}</Text>
          <Text style={styles.secondary}>Điều kiện thực tế sau khi bạn thực hiện</Text>
          {feedbackButtons(record)}
        </View>)}
      </View>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 14, paddingBottom: 32, gap: 14 },
  layout: { gap: 14 },
  wideLayout: { flexDirection: 'row', alignItems: 'flex-start' },
  profileColumn: { width: '36%', gap: 14 },
  column: { flex: 1, minWidth: 0, gap: 14 },
  banner: { ...glass, backgroundColor: THEME.hero, padding: 18, gap: 5 },
  title: { fontSize: 21, color: THEME.text, fontWeight: '800' },
  heading: { fontSize: 16, color: THEME.text, fontWeight: '700' },
  label: { fontSize: 13, color: THEME.text, fontWeight: '600' },
  secondary: { fontSize: 13, color: THEME.textMuted, lineHeight: 19 },
  advice: { color: THEME.text, fontSize: 14, lineHeight: 21 },
  card: { ...glass, padding: 16, gap: 10 },
  scoreTrack: { backgroundColor: THEME.surfaceAlt, borderRadius: 6, overflow: 'hidden', height: 5 },
  scoreFill: { height: 5, backgroundColor: THEME.accent },
  editorGroup: { backgroundColor: THEME.surfaceAlt, borderRadius: 16, padding: 12, gap: 9 },
  header: { flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: 7 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  preference: { gap: 6, borderTopWidth: 1, borderColor: THEME.border, paddingTop: 8 },
  warning: { color: THEME.warning, fontSize: 13, lineHeight: 18 },
  chip: { backgroundColor: THEME.surfaceAlt, borderColor: THEME.border, borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 7 },
  selected: { borderColor: THEME.primary },
  chipText: { color: THEME.textMuted, fontSize: 13 },
  selectedText: { color: THEME.primary, fontWeight: '700' },
  link: { color: THEME.primary, fontWeight: '700', paddingHorizontal: 3 },
  time: { color: THEME.primary, fontSize: 13, fontWeight: '700' },
  input: { borderWidth: 1, borderColor: THEME.border, backgroundColor: THEME.bg, borderRadius: 8, color: THEME.text, padding: 8 },
  timeField: { flex: 1, minWidth: 90, gap: 4 },
  save: { alignSelf: 'flex-start', backgroundColor: THEME.primary, borderRadius: 8, padding: 9 },
  saveText: { color: THEME.bg, fontWeight: '700' },
});
