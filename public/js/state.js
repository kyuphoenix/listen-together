/**
 * 全局状态与 DOM 元素索引
 */

import { getBrowserFingerprint } from './fingerprint.js';

// 获取基于浏览器硬件与渲染环境特征生成的稳定指纹
const fp = getBrowserFingerprint();

export const state = {
  socket: null,
  currentRoomId: null,
  roomState: null,
  fingerprint: fp,
  userId: fp.id,
  username: localStorage.getItem('listen_username') || fp.defaultUsername,
  myRole: 'member', // 'owner' | 'admin' | 'member'
  audioUnlocked: false,
  isSeekingLocally: false,
  pendingSeekTime: 0,
  lastSeekTimestamp: 0,
  usingStreamProxy: false,
  anchorSeconds: 0,
  anchorTimestamp: 0,
  roomVersion: 0,
  adminToken: localStorage.getItem('admin_token') || sessionStorage.getItem('admin_token') || null
};

export const elements = {
  // 顶栏
  brandLogo: document.getElementById('brandLogo'),
  cfgAdminPath: document.getElementById('cfgAdminPath'),
  userProfileArea: document.getElementById('userProfileArea'),
  headerAvatar: document.getElementById('headerAvatar'),
  headerUsername: document.getElementById('headerUsername'),
  headerFpBadge: document.getElementById('headerFpBadge'),
  leaveRoomBtn: document.getElementById('leaveRoomBtn'),
  toastContainer: document.getElementById('toastContainer'),

  // 大厅视图
  lobbyView: document.getElementById('lobbyView'),
  createRoomName: document.getElementById('createRoomName'),
  createNickname: document.getElementById('createNickname'),
  createRoomType: document.getElementById('createRoomType'),
  createRoomVisible: document.getElementById('createRoomVisible'),
  createRoomBitrate: document.getElementById('createRoomBitrate'),
  createRoomNeedPwd: document.getElementById('createRoomNeedPwd'),
  createRoomPwdGroup: document.getElementById('createRoomPwdGroup'),
  createRoomPassword: document.getElementById('createRoomPassword'),
  createRoomBtn: document.getElementById('createRoomBtn'),
  joinRoomId: document.getElementById('joinRoomId'),
  joinNickname: document.getElementById('joinNickname'),
  joinRoomPassword: document.getElementById('joinRoomPassword'),
  joinRoomBtn: document.getElementById('joinRoomBtn'),
  refreshRoomsBtn: document.getElementById('refreshRoomsBtn'),
  roomsList: document.getElementById('roomsList'),
  myRoomsList: document.getElementById('myRoomsList'),
  myCreatedRoomsSection: document.getElementById('myCreatedRoomsSection'),
  myCreatedRoomsList: document.getElementById('myCreatedRoomsList'),
  myJoinedRoomsSection: document.getElementById('myJoinedRoomsSection'),
  myJoinedRoomsList: document.getElementById('myJoinedRoomsList'),
  clearMyRoomsBtn: document.getElementById('clearMyRoomsBtn'),

  // 房间视图
  roomView: document.getElementById('roomView'),
  roomTitle: document.getElementById('roomTitle'),
  roomDisplayId: document.getElementById('roomDisplayId'),
  myRoleBadge: document.getElementById('myRoleBadge'),
  roomIdBadge: document.getElementById('roomIdBadge'),
  roomTypeBadge: document.getElementById('roomTypeBadge'),
  roomVisibleBadge: document.getElementById('roomVisibleBadge'),
  roomBitrateBadge: document.getElementById('roomBitrateBadge'),
  syncStatusBadge: document.getElementById('syncStatusBadge'),
  openMembersBtn: document.getElementById('openMembersBtn'),
  memberCountLabel: document.getElementById('memberCountLabel'),
  openSettingsBtn: document.getElementById('openSettingsBtn'),
  deleteRoomTopBtn: document.getElementById('deleteRoomTopBtn'),
  copyInviteBtn: document.getElementById('copyInviteBtn'),
  autoplayBanner: document.getElementById('autoplayBanner'),
  enableAudioBtn: document.getElementById('enableAudioBtn'),

  // 播放器组件
  audioPlayer: document.getElementById('audioPlayer'),
  vinylDisc: document.getElementById('vinylDisc'),
  playerCover: document.getElementById('playerCover'),
  playerSongTitle: document.getElementById('playerSongTitle'),
  playerArtist: document.getElementById('playerArtist'),
  playerAlbum: document.getElementById('playerAlbum'),
  currentTimeLabel: document.getElementById('currentTimeLabel'),
  totalTimeLabel: document.getElementById('totalTimeLabel'),
  progressBarBg: document.getElementById('progressBarBg'),
  progressBarFill: document.getElementById('progressBarFill'),
  progressBarThumb: document.getElementById('progressBarThumb'),
  playerControls: document.getElementById('playerControls'),
  playPauseBtn: document.getElementById('playPauseBtn'),
  prevSongBtn: document.getElementById('prevSongBtn'),
  nextSongBtn: document.getElementById('nextSongBtn'),
  memberControlNotice: document.getElementById('memberControlNotice'),
  volumeSlider: document.getElementById('volumeSlider'),
  streamUrlLink: document.getElementById('streamUrlLink'),

  // 歌单与搜索选项卡
  tabPlaylistBtn: document.getElementById('tabPlaylistBtn'),
  tabSearchBtn: document.getElementById('tabSearchBtn'),
  tabPlaylistContent: document.getElementById('tabPlaylistContent'),
  tabSearchContent: document.getElementById('tabSearchContent'),
  playlistCount: document.getElementById('playlistCount'),
  playlistHintText: document.getElementById('playlistHintText'),
  playlistContainer: document.getElementById('playlistContainer'),
  emptySearchPromptBtn: document.getElementById('emptySearchPromptBtn'),

  // 搜索相关
  searchInput: document.getElementById('searchInput'),
  searchBtn: document.getElementById('searchBtn'),
  searchResultsContainer: document.getElementById('searchResultsContainer'),

  // 成员模态框
  membersModal: document.getElementById('membersModal'),
  closeMembersModalBtn: document.getElementById('closeMembersModalBtn'),
  membersListContainer: document.getElementById('membersListContainer'),

  // 房间设置模态框
  roomSettingsModal: document.getElementById('roomSettingsModal'),
  closeSettingsModalBtn: document.getElementById('closeSettingsModalBtn'),
  setRoomName: document.getElementById('setRoomName'),
  setRoomBitrate: document.getElementById('setRoomBitrate'),
  setRoomVisible: document.getElementById('setRoomVisible'),
  deleteRoomBtn: document.getElementById('deleteRoomBtn'),
  saveRoomSettingsBtn: document.getElementById('saveRoomSettingsBtn'),

  // 密码验证模态框
  passwordPromptModal: document.getElementById('passwordPromptModal'),
  closePwdModalBtn: document.getElementById('closePwdModalBtn'),
  pwdModalDesc: document.getElementById('pwdModalDesc'),
  promptRoomPassword: document.getElementById('promptRoomPassword'),
  cancelPromptPasswordBtn: document.getElementById('cancelPromptPasswordBtn'),
  submitPromptPasswordBtn: document.getElementById('submitPromptPasswordBtn'),

  // 管理后台视图
  adminView: document.getElementById('adminView'),
  adminLoginBox: document.getElementById('adminLoginBox'),
  adminPasswordInput: document.getElementById('adminPasswordInput'),
  adminLoginBtn: document.getElementById('adminLoginBtn'),
  adminDashboardBox: document.getElementById('adminDashboardBox'),
  adminStatusPills: document.getElementById('adminStatusPills'),
  adminLogoutBtn: document.getElementById('adminLogoutBtn'),
  cfgPreferBitrate: document.getElementById('cfgPreferBitrate'),
  cfgEnableUnblock: document.getElementById('cfgEnableUnblock'),
  cfgCookie: document.getElementById('cfgCookie'),
  cfgCustomApi: document.getElementById('cfgCustomApi'),
  cfgDefaultRoomName: document.getElementById('cfgDefaultRoomName'),
  cfgMaxPlaylist: document.getElementById('cfgMaxPlaylist'),
  cfgMaxInactiveDays: document.getElementById('cfgMaxInactiveDays'),
  saveConfigBtn: document.getElementById('saveConfigBtn'),
  refreshAdminRoomsBtn: document.getElementById('refreshAdminRoomsBtn'),
  adminRoomsTableContainer: document.getElementById('adminRoomsTableContainer'),
  oldAdminPwd: document.getElementById('oldAdminPwd'),
  newAdminPwd: document.getElementById('newAdminPwd'),
  confirmNewAdminPwd: document.getElementById('confirmNewAdminPwd'),
  changePwdBtn: document.getElementById('changePwdBtn')
};
