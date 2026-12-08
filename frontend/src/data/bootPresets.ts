/**
 * Lightweight cold-boot desktop defaults extracted from docs/presets.json.
 * Kept strictly free of the heavy 161-link navigation directory & wallpaper gallery
 * so Vite never emits a blocking <link rel="modulepreload"> for presets-data on first paint.
 * Parity with docs/presets.json is enforced by unit tests in frontend/tests/.
 */
import type { SearchEngine, UserSettings } from '../types/index.ts';

export interface RawBootPresetItem {
  id: string;
  type: string;
  name: string;
  size: string;
  url?: string;
  icon?: string;
  iconText?: string;
  bgColor?: string;
  description?: string;
  children?: RawBootPresetItem[];
  widgetType?: string;
  action?: string;
  config?: unknown;
  shell?: unknown;
}

export interface RawBootPresetPage {
  id: string;
  name: string;
  pinned?: boolean;
  items: RawBootPresetItem[];
}

export interface RawBootDockItem {
  id: string;
  type: string;
  name: string;
  url?: string;
  icon?: string;
  iconText?: string;
  bgColor?: string;
  action?: string;
}

export interface RawBootTodoItem {
  id: string;
  text: string;
  done: boolean;
  priority?: string;
  createdAt: string;
}

export interface RawBootNoteItem {
  id: string;
  title: string;
  content: string;
  color?: string;
  theme?: string;
  updatedAt: string;
}

export interface RawBootWidgetData {
  todos: RawBootTodoItem[];
  notes: RawBootNoteItem[];
  weatherCity: string;
  weatherCoords?: {
    lat: number;
    lon: number;
  };
  pomodoro: {
    focusMinutes: number;
    shortBreakMinutes: number;
    longBreakMinutes: number;
    completedCount: number;
  };
}

export type RawBootSettings = Omit<UserSettings, "wallpaper" | "layout"> & {
  wallpaper: Omit<UserSettings["wallpaper"], "type"> & { type: string };
  layout: Omit<UserSettings["layout"], "mode" | "theme"> & { mode: string; theme: string };
};

export interface BootPresetsSource {
  searchEngines: SearchEngine[];
  defaultDesktopPages: RawBootPresetPage[];
  defaultDock: RawBootDockItem[];
  defaultSettings: RawBootSettings;
  defaultWidgetData: RawBootWidgetData;
}

export const BOOT_PRESETS: BootPresetsSource = {
  "searchEngines": [
    {
      "id": "baidu",
      "name": "百度",
      "url": "https://www.baidu.com/s?wd={query}",
      "icon": "https://www.baidu.com/favicon.ico",
      "enabled": true,
      "defaultActive": true
    },
    {
      "id": "google",
      "name": "Google",
      "url": "https://www.google.com/search?q={query}",
      "icon": "https://www.google.com/favicon.ico",
      "enabled": true,
      "defaultActive": true
    },
    {
      "id": "bing",
      "name": "必应",
      "url": "https://cn.bing.com/search?q={query}",
      "icon": "https://cn.bing.com/sa/simg/favicon-trans-bg-blue-mg.ico",
      "enabled": true,
      "defaultActive": true
    },
    {
      "id": "sogou",
      "name": "搜狗",
      "url": "https://www.sogou.com/web?query={query}",
      "icon": "https://www.sogou.com/favicon.ico",
      "enabled": false,
      "defaultActive": false
    },
    {
      "id": "so360",
      "name": "360搜索",
      "url": "https://www.so.com/s?q={query}",
      "icon": "https://www.so.com/favicon.ico",
      "enabled": false,
      "defaultActive": false
    },
    {
      "id": "github",
      "name": "GitHub",
      "url": "https://github.com/search?q={query}",
      "icon": "https://github.com/favicon.ico",
      "enabled": false,
      "defaultActive": false
    },
    {
      "id": "mdn",
      "name": "MDN",
      "url": "https://developer.mozilla.org/zh-CN/search?q={query}",
      "icon": "https://developer.mozilla.org/favicon-48x48.png",
      "enabled": false,
      "defaultActive": false
    },
    {
      "id": "stackoverflow",
      "name": "StackOverflow",
      "url": "https://stackoverflow.com/search?q={query}",
      "icon": "https://stackoverflow.com/favicon.ico",
      "enabled": false,
      "defaultActive": false
    },
    {
      "id": "duckduckgo",
      "name": "DuckDuckGo",
      "url": "https://duckduckgo.com/?q={query}",
      "icon": "https://duckduckgo.com/favicon.ico",
      "enabled": false,
      "defaultActive": false
    },
    {
      "id": "scholar",
      "name": "Google学术",
      "url": "https://scholar.google.com/scholar?q={query}",
      "icon": "https://scholar.google.com/favicon.ico",
      "enabled": false,
      "defaultActive": false
    },
    {
      "id": "fsou",
      "name": "F搜",
      "url": "https://fsoufsou.com/search?q={query}",
      "icon": "https://fsoufsou.com/favicon.ico",
      "enabled": false,
      "defaultActive": false
    },
    {
      "id": "zhihu",
      "name": "知乎",
      "url": "https://www.zhihu.com/search?type=content&q={query}",
      "icon": "https://static.zhihu.com/heifetz/favicon.ico",
      "enabled": false,
      "defaultActive": false
    },
    {
      "id": "weibo",
      "name": "微博",
      "url": "https://s.weibo.com/weibo?q={query}",
      "icon": "https://weibo.com/favicon.ico",
      "enabled": false,
      "defaultActive": false
    },
    {
      "id": "douban",
      "name": "豆瓣",
      "url": "https://www.douban.com/search?q={query}",
      "icon": "https://www.douban.com/favicon.ico",
      "enabled": false,
      "defaultActive": false
    },
    {
      "id": "toutiao",
      "name": "头条搜索",
      "url": "https://so.toutiao.com/search?keyword={query}",
      "icon": "https://www.toutiao.com/favicon.ico",
      "enabled": false,
      "defaultActive": false
    },
    {
      "id": "taobao",
      "name": "淘宝",
      "url": "https://s.taobao.com/search?q={query}",
      "icon": "https://www.taobao.com/favicon.ico",
      "enabled": false,
      "defaultActive": false
    },
    {
      "id": "jd",
      "name": "京东",
      "url": "https://search.jd.com/Search?keyword={query}",
      "icon": "https://www.jd.com/favicon.ico",
      "enabled": false,
      "defaultActive": false
    },
    {
      "id": "douyin",
      "name": "抖音",
      "url": "https://www.douyin.com/search/{query}",
      "icon": "https://www.douyin.com/favicon.ico",
      "enabled": false,
      "defaultActive": false
    },
    {
      "id": "bilibili",
      "name": "哔哩哔哩",
      "url": "https://search.bilibili.com/all?keyword={query}",
      "icon": "https://www.bilibili.com/favicon.ico",
      "enabled": false,
      "defaultActive": false
    }
  ],
  "defaultDesktopPages": [
    {
      "id": "page-1",
      "name": "桌面 1",
      "items": [
        {
          "id": "folder-news",
          "type": "folder",
          "name": "新闻",
          "size": "1x1",
          "bgColor": "rgba(255, 255, 255, 0.3)",
          "children": [
            {
              "id": "f-news-thepaper",
              "type": "link",
              "name": "澎湃新闻",
              "size": "1x1",
              "url": "https://www.thepaper.cn/",
              "icon": "https://www.thepaper.cn/favicon.ico",
              "iconText": "澎湃",
              "bgColor": "#1F2937",
              "description": "专注时政与思想的深度原创中文新闻媒体"
            },
            {
              "id": "f-news-jiemian",
              "type": "link",
              "name": "界面新闻",
              "size": "1x1",
              "url": "https://www.jiemian.com/",
              "icon": "https://www.jiemian.com/favicon.ico",
              "iconText": "界面",
              "bgColor": "#E60012",
              "description": "面向商业与职场人群的高品质财经新闻"
            },
            {
              "id": "f-news-caixin",
              "type": "link",
              "name": "财新网",
              "size": "1x1",
              "url": "https://www.caixin.com/",
              "icon": "https://www.caixin.com/favicon.ico",
              "iconText": "财新",
              "bgColor": "#003B71",
              "description": "专业严谨的财经调查报道与宏观经济资讯"
            },
            {
              "id": "f-news-ifeng",
              "type": "link",
              "name": "凤凰网",
              "size": "1x1",
              "url": "https://www.ifeng.com/",
              "icon": "https://www.ifeng.com/favicon.ico",
              "iconText": "凤凰",
              "bgColor": "#D9232E",
              "description": "全球视野的综合门户新闻与深度评论"
            },
            {
              "id": "f-news-163news",
              "type": "link",
              "name": "网易新闻",
              "size": "1x1",
              "url": "https://news.163.com/",
              "icon": "https://news.163.com/favicon.ico",
              "iconText": "网易",
              "bgColor": "#D81E06",
              "description": "有态度的新闻门户与热点跟帖互动"
            },
            {
              "id": "f-news-huxiu",
              "type": "link",
              "name": "虎嗅",
              "size": "1x1",
              "url": "https://www.huxiu.com/",
              "icon": "https://www.huxiu.com/favicon.ico",
              "iconText": "虎嗅",
              "bgColor": "#111827",
              "description": "聚焦科技、商业与消费趋势的深度评论"
            },
            {
              "id": "f-news-guancha",
              "type": "link",
              "name": "观察者网",
              "size": "1x1",
              "url": "https://www.guancha.cn/",
              "icon": "https://www.guancha.cn/favicon.ico",
              "iconText": "观察",
              "bgColor": "#C8102E",
              "description": "国内外时政热点评论与国际局势分析"
            },
            {
              "id": "f-news-zaobao",
              "type": "link",
              "name": "联合早报",
              "size": "1x1",
              "url": "https://www.zaobao.com/",
              "icon": "https://www.zaobao.com/favicon.ico",
              "iconText": "早报",
              "bgColor": "#0B5394",
              "description": "新加坡权威华文媒体，聚焦亚太与国际新闻"
            },
            {
              "id": "f-news-reuters",
              "type": "link",
              "name": "Reuters 路透社",
              "size": "1x1",
              "url": "https://www.reuters.com/",
              "icon": "https://www.reuters.com/favicon.ico",
              "iconText": "RT",
              "bgColor": "#FF8000",
              "description": "全球实时财经、地缘政治与科技通讯社"
            }
          ]
        },
        {
          "id": "folder-media",
          "type": "folder",
          "name": "影音",
          "size": "1x1",
          "bgColor": "rgba(255, 255, 255, 0.3)",
          "children": [
            {
              "id": "f-media-qqvideo",
              "type": "link",
              "name": "腾讯视频",
              "size": "1x1",
              "url": "https://v.qq.com/",
              "icon": "https://v.qq.com/favicon.ico",
              "iconText": "腾视",
              "bgColor": "#FF7F00",
              "description": "热门独播剧集、动漫、体育与纪录片"
            },
            {
              "id": "f-media-youku",
              "type": "link",
              "name": "优酷",
              "size": "1x1",
              "url": "https://www.youku.com/",
              "icon": "https://www.youku.com/favicon.ico",
              "iconText": "优酷",
              "bgColor": "#00A0E9",
              "description": "阿里大文娱旗下综合长视频播放平台"
            },
            {
              "id": "f-media-mgtv",
              "type": "link",
              "name": "芒果TV",
              "size": "1x1",
              "url": "https://www.mgtv.com/",
              "icon": "https://www.mgtv.com/favicon.ico",
              "iconText": "芒果",
              "bgColor": "#FF5F00",
              "description": "湖南广电旗下热门综艺与精品剧集平台"
            },
            {
              "id": "f-media-douban-movie",
              "type": "link",
              "name": "豆瓣电影",
              "size": "1x1",
              "url": "https://movie.douban.com/",
              "icon": "https://movie.douban.com/favicon.ico",
              "iconText": "豆瓣",
              "bgColor": "#007722",
              "description": "高可信度电影评分、影评与片单社区"
            },
            {
              "id": "f-media-qqmusic",
              "type": "link",
              "name": "QQ音乐",
              "size": "1x1",
              "url": "https://y.qq.com/",
              "icon": "https://y.qq.com/favicon.ico",
              "iconText": "Q音",
              "bgColor": "#31C27C",
              "description": "海量正版无损曲库与数字音乐播放平台"
            },
            {
              "id": "f-media-ximalaya",
              "type": "link",
              "name": "喜马拉雅",
              "size": "1x1",
              "url": "https://www.ximalaya.com/",
              "icon": "https://www.ximalaya.com/favicon.ico",
              "iconText": "喜马",
              "bgColor": "#F86442",
              "description": "有声书、播客与音频知识分享平台"
            },
            {
              "id": "f-media-youtube",
              "type": "link",
              "name": "YouTube",
              "size": "1x1",
              "url": "https://www.youtube.com/",
              "icon": "https://www.youtube.com/favicon.ico",
              "iconText": "YT",
              "bgColor": "#FF0000",
              "description": "全球最大的视频创作者与长短视频平台"
            },
            {
              "id": "f-media-spotify",
              "type": "link",
              "name": "Spotify",
              "size": "1x1",
              "url": "https://open.spotify.com/",
              "icon": "https://open.spotify.com/favicon.ico",
              "iconText": "SP",
              "bgColor": "#1DB954",
              "description": "全球流媒体音乐与播客播放服务"
            },
            {
              "id": "f-media-bilibili",
              "type": "link",
              "name": "哔哩哔哩",
              "size": "1x1",
              "url": "https://www.bilibili.com/",
              "icon": "https://www.bilibili.com/favicon.ico",
              "iconText": "B站",
              "bgColor": "#FB7299",
              "description": "国内领先的年轻人文化社区和弹幕视频网站"
            }
          ]
        },
        {
          "id": "folder-tech",
          "type": "folder",
          "name": "科技资讯",
          "size": "1x1",
          "bgColor": "rgba(255, 255, 255, 0.3)",
          "children": [
            {
              "id": "f-tech-36kr",
              "type": "link",
              "name": "36氪",
              "size": "1x1",
              "url": "https://36kr.com/",
              "icon": "https://36kr.com/favicon.ico",
              "iconText": "36氪",
              "bgColor": "#1D6FE2",
              "description": "科技创投、商业模式与新经济产业媒体"
            },
            {
              "id": "f-tech-sspai",
              "type": "link",
              "name": "少数派",
              "size": "1x1",
              "url": "https://sspai.com/",
              "icon": "https://sspai.com/favicon.ico",
              "iconText": "少数",
              "bgColor": "#D7191A",
              "description": "高效工作方法、数码好物与效率软件评测"
            },
            {
              "id": "f-tech-ifanr",
              "type": "link",
              "name": "爱范儿",
              "size": "1x1",
              "url": "https://www.ifanr.com/",
              "icon": "https://www.ifanr.com/favicon.ico",
              "iconText": "爱范",
              "bgColor": "#E53935",
              "description": "聚焦消费电子、智能汽车与未来生活方式"
            },
            {
              "id": "f-tech-ithome",
              "type": "link",
              "name": "IT之家",
              "size": "1x1",
              "url": "https://www.ithome.com/",
              "icon": "https://www.ithome.com/favicon.ico",
              "iconText": "IT家",
              "bgColor": "#D22222",
              "description": "快速跟进软硬件、数码与科技行业快讯"
            },
            {
              "id": "f-tech-geekpark",
              "type": "link",
              "name": "极客公园",
              "size": "1x1",
              "url": "https://www.geekpark.net/",
              "icon": "https://www.geekpark.net/favicon.ico",
              "iconText": "极客",
              "bgColor": "#111827",
              "description": "追踪前沿科技创新与产品演进的极客媒体"
            },
            {
              "id": "f-tech-hackernews",
              "type": "link",
              "name": "Hacker News",
              "size": "1x1",
              "url": "https://news.ycombinator.com/",
              "icon": "https://news.ycombinator.com/favicon.ico",
              "iconText": "HN",
              "bgColor": "#FF6600",
              "description": "Y Combinator 旗下全球极客科技新闻聚合"
            },
            {
              "id": "f-tech-techcrunch",
              "type": "link",
              "name": "TechCrunch",
              "size": "1x1",
              "url": "https://techcrunch.com/",
              "icon": "https://techcrunch.com/favicon.ico",
              "iconText": "TC",
              "bgColor": "#0A9E01",
              "description": "硅谷权威科技创业与风险投资新闻媒体"
            },
            {
              "id": "f-tech-theverge",
              "type": "link",
              "name": "The Verge",
              "size": "1x1",
              "url": "https://www.theverge.com/",
              "icon": "https://www.theverge.com/favicon.ico",
              "iconText": "TV",
              "bgColor": "#E5127D",
              "description": "消费科技评测、AI 动态与数字文化报道"
            },
            {
              "id": "f-tech-v2ex",
              "type": "link",
              "name": "V2EX",
              "size": "1x1",
              "url": "https://www.v2ex.com/",
              "icon": "https://www.v2ex.com/favicon.ico",
              "iconText": "V2",
              "bgColor": "#333333",
              "description": "创意工作者与开发者高质量讨论社区"
            }
          ]
        },
        {
          "id": "folder-dev",
          "type": "folder",
          "name": "编程",
          "size": "1x1",
          "bgColor": "rgba(255, 255, 255, 0.3)",
          "children": [
            {
              "id": "f-dev-github",
              "type": "link",
              "name": "GitHub",
              "size": "1x1",
              "url": "https://github.com/",
              "icon": "https://github.com/favicon.ico",
              "iconText": "GH",
              "bgColor": "#24292F",
              "description": "全球最大的开源代码托管与协作开发平台"
            },
            {
              "id": "f-dev-mdn",
              "type": "link",
              "name": "MDN Web Docs",
              "size": "1x1",
              "url": "https://developer.mozilla.org/zh-CN/",
              "icon": "https://developer.mozilla.org/favicon.ico",
              "iconText": "MDN",
              "bgColor": "#1B1B1B",
              "description": "权威的 Web 前端标准与 API 查阅文档"
            },
            {
              "id": "f-dev-stackoverflow",
              "type": "link",
              "name": "Stack Overflow",
              "size": "1x1",
              "url": "https://stackoverflow.com/",
              "icon": "https://stackoverflow.com/favicon.ico",
              "iconText": "SO",
              "bgColor": "#F48024",
              "description": "全球程序员技术问答与排错知识库"
            },
            {
              "id": "f-dev-juejin",
              "type": "link",
              "name": "稀土掘金",
              "size": "1x1",
              "url": "https://juejin.cn/",
              "icon": "https://juejin.cn/favicon.ico",
              "iconText": "掘金",
              "bgColor": "#1E80FF",
              "description": "中文开发者技术文章、沸点与实战社区"
            },
            {
              "id": "f-dev-segmentfault",
              "type": "link",
              "name": "思否 SegmentFault",
              "size": "1x1",
              "url": "https://segmentfault.com/",
              "icon": "https://segmentfault.com/favicon.ico",
              "iconText": "思否",
              "bgColor": "#009A61",
              "description": "中文开发者技术问答、专栏与开源活动社区"
            },
            {
              "id": "f-dev-rustlang",
              "type": "link",
              "name": "Rust 官网",
              "size": "1x1",
              "url": "https://www.rust-lang.org/zh-CN/",
              "icon": "https://www.rust-lang.org/favicon.ico",
              "iconText": "Rust",
              "bgColor": "#B7410E",
              "description": "赋能每个人构建可靠且高效软件的系统语言"
            },
            {
              "id": "f-dev-leetcode",
              "type": "link",
              "name": "力扣 LeetCode",
              "size": "1x1",
              "url": "https://leetcode.cn/",
              "icon": "https://leetcode.cn/favicon.ico",
              "iconText": "LC",
              "bgColor": "#FFA116",
              "description": "算法刷题、面试题库与在线编程评测"
            },
            {
              "id": "f-dev-codepen",
              "type": "link",
              "name": "CodePen",
              "size": "1x1",
              "url": "https://codepen.io/",
              "icon": "https://codepen.io/favicon.ico",
              "iconText": "CP",
              "bgColor": "#1E1F26",
              "description": "前端 HTML/CSS/JS 在线实时演示与灵感实验"
            },
            {
              "id": "f-dev-regex101",
              "type": "link",
              "name": "Regex101",
              "size": "1x1",
              "url": "https://regex101.com/",
              "icon": "https://regex101.com/favicon.ico",
              "iconText": "Reg",
              "bgColor": "#2B5B84",
              "description": "在线正则表达式实时调试、可视化解析工具"
            }
          ]
        },
        {
          "id": "folder-design",
          "type": "folder",
          "name": "设计",
          "size": "1x1",
          "bgColor": "rgba(255, 255, 255, 0.3)",
          "children": [
            {
              "id": "f-design-figma",
              "type": "link",
              "name": "Figma",
              "size": "1x1",
              "url": "https://www.figma.com/",
              "icon": "https://www.figma.com/favicon.ico",
              "iconText": "Fg",
              "bgColor": "#1E1E1E",
              "description": "云端实时协作的界面与原型设计工具"
            },
            {
              "id": "f-design-huaban",
              "type": "link",
              "name": "花瓣网",
              "size": "1x1",
              "url": "https://huaban.com/",
              "icon": "https://huaban.com/favicon.ico",
              "iconText": "花瓣",
              "bgColor": "#E53E3E",
              "description": "设计师采集灵感、配色与版式参考的素材库"
            },
            {
              "id": "f-design-zcool",
              "type": "link",
              "name": "站酷 ZCOOL",
              "size": "1x1",
              "url": "https://www.zcool.com.cn/",
              "icon": "https://www.zcool.com.cn/favicon.ico",
              "iconText": "站酷",
              "bgColor": "#FFE300",
              "description": "中国设计师互动平台与原创作品集"
            },
            {
              "id": "f-design-dribbble",
              "type": "link",
              "name": "Dribbble",
              "size": "1x1",
              "url": "https://dribbble.com/",
              "icon": "https://dribbble.com/favicon.ico",
              "iconText": "Dr",
              "bgColor": "#EA4C89",
              "description": "全球 UI/UX 与视觉设计灵感社区"
            },
            {
              "id": "f-design-behance",
              "type": "link",
              "name": "Behance",
              "size": "1x1",
              "url": "https://www.behance.net/",
              "icon": "https://www.behance.net/favicon.ico",
              "iconText": "Bē",
              "bgColor": "#1769FF",
              "description": "Adobe 旗下全球创意作品展示平台"
            },
            {
              "id": "f-design-uisdc",
              "type": "link",
              "name": "优设网",
              "size": "1x1",
              "url": "https://www.uisdc.com/",
              "icon": "https://www.uisdc.com/favicon.ico",
              "iconText": "优设",
              "bgColor": "#FF6B00",
              "description": "设计师学习教程、软件技巧与灵感推荐"
            },
            {
              "id": "f-design-iconfont",
              "type": "link",
              "name": "Iconfont 阿里图标",
              "size": "1x1",
              "url": "https://www.iconfont.cn/",
              "icon": "https://www.iconfont.cn/favicon.ico",
              "iconText": "图标",
              "bgColor": "#5B4BFF",
              "description": "国内最常用的矢量图标库与 SVG 在线管理"
            },
            {
              "id": "f-design-unsplash",
              "type": "link",
              "name": "Unsplash",
              "size": "1x1",
              "url": "https://unsplash.com/",
              "icon": "https://unsplash.com/favicon.ico",
              "iconText": "US",
              "bgColor": "#111111",
              "description": "全球高质量免版权高清摄影图片社区"
            },
            {
              "id": "f-design-pinterest",
              "type": "link",
              "name": "Pinterest",
              "size": "1x1",
              "url": "https://www.pinterest.com/",
              "icon": "https://www.pinterest.com/favicon.ico",
              "iconText": "Pin",
              "bgColor": "#E60023",
              "description": "全球瀑布流视觉灵感发现与创意拼贴社区"
            }
          ]
        },
        {
          "id": "folder-ai",
          "type": "folder",
          "name": "AI",
          "size": "1x1",
          "bgColor": "rgba(255, 255, 255, 0.3)",
          "children": [
            {
              "id": "f-ai-chatgpt",
              "type": "link",
              "name": "ChatGPT",
              "size": "1x1",
              "url": "https://chatgpt.com/",
              "icon": "https://chatgpt.com/favicon.ico",
              "iconText": "GPT",
              "bgColor": "#10A37F",
              "description": "OpenAI 旗舰多模态人工智能对话平台"
            },
            {
              "id": "f-ai-claude",
              "type": "link",
              "name": "Claude",
              "size": "1x1",
              "url": "https://claude.ai/",
              "icon": "https://claude.ai/favicon.ico",
              "iconText": "CL",
              "bgColor": "#D97757",
              "description": "Anthropic 擅长长文本分析与编程的 AI 助手"
            },
            {
              "id": "f-ai-deepseek",
              "type": "link",
              "name": "DeepSeek",
              "size": "1x1",
              "url": "https://chat.deepseek.com/",
              "icon": "https://chat.deepseek.com/favicon.ico",
              "iconText": "DS",
              "bgColor": "#4D6BFE",
              "description": "高性能开源推理大模型与智能对话助手"
            },
            {
              "id": "f-ai-kimi",
              "type": "link",
              "name": "Kimi 智能助手",
              "size": "1x1",
              "url": "https://kimi.moonshot.cn/",
              "icon": "https://kimi.moonshot.cn/favicon.ico",
              "iconText": "Kimi",
              "bgColor": "#1A1A1A",
              "description": "月之暗面长上下文文档阅读与联网问答 AI"
            },
            {
              "id": "f-ai-qwen",
              "type": "link",
              "name": "通义千问",
              "size": "1x1",
              "url": "https://tongyi.aliyun.com/",
              "icon": "https://tongyi.aliyun.com/favicon.ico",
              "iconText": "通义",
              "bgColor": "#615CED",
              "description": "阿里云全能大语言模型与办公创作助手"
            },
            {
              "id": "f-ai-doubao",
              "type": "link",
              "name": "豆包",
              "size": "1x1",
              "url": "https://www.doubao.com/",
              "icon": "https://www.doubao.com/favicon.ico",
              "iconText": "豆包",
              "bgColor": "#3B82F6",
              "description": "字节跳动打造的智能对话、写作与语音助手"
            },
            {
              "id": "f-ai-metaso",
              "type": "link",
              "name": "秘塔AI搜索",
              "size": "1x1",
              "url": "https://metaso.cn/",
              "icon": "https://metaso.cn/favicon.ico",
              "iconText": "秘塔",
              "bgColor": "#2563EB",
              "description": "无广告直达答案的深度研究型 AI 搜索引擎"
            },
            {
              "id": "f-ai-huggingface",
              "type": "link",
              "name": "Hugging Face",
              "size": "1x1",
              "url": "https://huggingface.co/",
              "icon": "https://huggingface.co/favicon.ico",
              "iconText": "HF",
              "bgColor": "#FFD21E",
              "description": "全球最大的开源 AI 模型、数据集与社区"
            },
            {
              "id": "f-ai-midjourney",
              "type": "link",
              "name": "Midjourney",
              "size": "1x1",
              "url": "https://www.midjourney.com/",
              "icon": "https://www.midjourney.com/favicon.ico",
              "iconText": "MJ",
              "bgColor": "#1E293B",
              "description": "顶级艺术表现力的 AI 文生图创作平台"
            }
          ]
        },
        {
          "id": "folder-cool",
          "type": "folder",
          "name": "酷站推荐",
          "size": "1x1",
          "bgColor": "rgba(255, 255, 255, 0.3)",
          "children": [
            {
              "id": "f-cool-producthunt",
              "type": "link",
              "name": "Product Hunt",
              "size": "1x1",
              "url": "https://www.producthunt.com/",
              "icon": "https://www.producthunt.com/favicon.ico",
              "iconText": "PH",
              "bgColor": "#DA552F",
              "description": "每日发现全球最新科技与独立软件产品"
            },
            {
              "id": "f-cool-appinn",
              "type": "link",
              "name": "小众软件",
              "size": "1x1",
              "url": "https://www.appinn.com/",
              "icon": "https://www.appinn.com/favicon.ico",
              "iconText": "小众",
              "bgColor": "#2563EB",
              "description": "持续分享免费、小巧、有趣的高效率工具软件"
            },
            {
              "id": "f-cool-iplaysoft",
              "type": "link",
              "name": "异次元软件世界",
              "size": "1x1",
              "url": "https://www.iplaysoft.com/",
              "icon": "https://www.iplaysoft.com/favicon.ico",
              "iconText": "异次",
              "bgColor": "#0EA5E9",
              "description": "精选实用装机软件、效率工具与数字资源评测"
            },
            {
              "id": "f-cool-smzdm",
              "type": "link",
              "name": "什么值得买",
              "size": "1x1",
              "url": "https://www.smzdm.com/",
              "icon": "https://www.smzdm.com/favicon.ico",
              "iconText": "值得",
              "bgColor": "#E62828",
              "description": "高性价比好价爆料、真实评测与消费指南"
            },
            {
              "id": "f-cool-tophub",
              "type": "link",
              "name": "今日热榜",
              "size": "1x1",
              "url": "https://tophub.today/",
              "icon": "https://tophub.today/favicon.ico",
              "iconText": "热榜",
              "bgColor": "#EF4444",
              "description": "聚合全网知乎、微博、36氪、GitHub 等实时热榜"
            },
            {
              "id": "f-cool-gcores",
              "type": "link",
              "name": "机核 GCORES",
              "size": "1x1",
              "url": "https://www.gcores.com/",
              "icon": "https://www.gcores.com/favicon.ico",
              "iconText": "机核",
              "bgColor": "#E11D48",
              "description": "游戏文化深度专栏、播客电台与二次元资讯"
            },
            {
              "id": "f-cool-allhistory",
              "type": "link",
              "name": "全历史",
              "size": "1x1",
              "url": "https://www.allhistory.com/",
              "icon": "https://www.allhistory.com/favicon.ico",
              "iconText": "全史",
              "bgColor": "#7C2D12",
              "description": "可视化时间轴、地图与人物关系历史图谱"
            },
            {
              "id": "f-cool-natgeo",
              "type": "link",
              "name": "国家地理",
              "size": "1x1",
              "url": "https://www.nationalgeographic.com/",
              "icon": "https://www.nationalgeographic.com/favicon.ico",
              "iconText": "地理",
              "bgColor": "#FFCC00",
              "description": "震撼全球自然摄影、人文探索与科学纪实"
            },
            {
              "id": "f-cool-helloworld",
              "type": "link",
              "name": "HelloGitHub",
              "size": "1x1",
              "url": "https://hellogithub.com/",
              "icon": "https://hellogithub.com/favicon.ico",
              "iconText": "HGH",
              "bgColor": "#1D4ED8",
              "description": "每月精选有趣、入门级且实用的开源项目推荐"
            }
          ]
        },
        {
          "id": "widget-weather",
          "type": "widget",
          "name": "天气",
          "size": "2x1",
          "widgetType": "weather",
          "bgColor": "#2563EB",
          "iconText": "天气",
          "description": "实时城市天气与未来几日预报"
        },
        {
          "id": "widget-ai",
          "type": "widget",
          "name": "AI助手",
          "size": "2x2",
          "widgetType": "ai",
          "action": "ai-chat",
          "bgColor": "#4F46E5",
          "iconText": "AI",
          "description": "快捷 AI 提问卡片，支持 OpenAI 兼容流式对话"
        },
        {
          "id": "widget-todo",
          "type": "widget",
          "name": "待办清单",
          "size": "2x2",
          "widgetType": "todo",
          "bgColor": "#0EA5E9",
          "iconText": "待办",
          "description": "桌面轻量待办事项勾选与优先级管理"
        },
        {
          "id": "p1-iqiyi",
          "type": "link",
          "name": "爱奇艺",
          "size": "1x1",
          "url": "https://www.iqiyi.com/",
          "icon": "https://www.iqiyi.com/favicon.ico",
          "iconText": "奇艺",
          "bgColor": "#00BE06",
          "description": "高清正版剧集、电影、综艺与动漫视频平台"
        },
        {
          "id": "p1-bilibili",
          "type": "link",
          "name": "哔哩哔哩",
          "size": "1x1",
          "url": "https://www.bilibili.com/",
          "icon": "https://www.bilibili.com/favicon.ico",
          "iconText": "B站",
          "bgColor": "#FB7299",
          "description": "国内领先的年轻人文化社区和弹幕视频网站"
        },
        {
          "id": "p1-music163",
          "type": "link",
          "name": "网易云音乐",
          "size": "1x1",
          "url": "https://music.163.com/",
          "icon": "https://music.163.com/favicon.ico",
          "iconText": "云音",
          "bgColor": "#C20C0C",
          "description": "专注发现与分享的音乐社区与歌单平台"
        },
        {
          "id": "p1-weibo",
          "type": "link",
          "name": "新浪微博",
          "size": "1x1",
          "url": "https://weibo.com/",
          "icon": "https://weibo.com/favicon.ico",
          "iconText": "微博",
          "bgColor": "#E6162D",
          "description": "实时热点热搜、明星动态与公共讨论广场"
        },
        {
          "id": "p1-zhihu",
          "type": "link",
          "name": "知乎",
          "size": "1x1",
          "url": "https://www.zhihu.com/",
          "icon": "https://www.zhihu.com/favicon.ico",
          "iconText": "知乎",
          "bgColor": "#0066FF",
          "description": "高质量专业问答、专栏文章与盐选内容社区"
        },
        {
          "id": "p1-taobao",
          "type": "link",
          "name": "淘宝",
          "size": "1x1",
          "url": "https://www.taobao.com/",
          "icon": "https://www.taobao.com/favicon.ico",
          "iconText": "淘宝",
          "bgColor": "#FF5000",
          "description": "国民级综合网购与海量精选好物平台"
        },
        {
          "id": "p1-jd",
          "type": "link",
          "name": "京东",
          "size": "1x1",
          "url": "https://www.jd.com/",
          "icon": "https://www.jd.com/favicon.ico",
          "iconText": "京东",
          "bgColor": "#E1251B",
          "description": "正品自营数码家电与极速物流购物平台"
        },
        {
          "id": "p1-tianyancha",
          "type": "link",
          "name": "天眼查",
          "size": "1x1",
          "url": "https://www.tianyancha.com/",
          "icon": "https://www.tianyancha.com/favicon.ico",
          "iconText": "天眼",
          "bgColor": "#0084FF",
          "description": "商业查询平台，查公司、查老板、查股权关系"
        },
        {
          "id": "p1-tencent-docs",
          "type": "link",
          "name": "腾讯文档",
          "size": "1x1",
          "url": "https://docs.qq.com/",
          "icon": "https://docs.qq.com/favicon.ico",
          "iconText": "腾文",
          "bgColor": "#1E6FFF",
          "description": "多人实时协作的在线文档、表格与幻灯片"
        },
        {
          "id": "p1-deepseek",
          "type": "link",
          "name": "DeepSeek",
          "size": "1x1",
          "url": "https://chat.deepseek.com/",
          "icon": "https://chat.deepseek.com/favicon.ico",
          "iconText": "DS",
          "bgColor": "#4D6BFE",
          "description": "高性能开源推理大模型与智能对话助手"
        },
        {
          "id": "p1-xiezuocat",
          "type": "link",
          "name": "秘塔写作猫",
          "size": "1x1",
          "url": "https://xiezuocat.com/",
          "icon": "https://xiezuocat.com/favicon.ico",
          "iconText": "写猫",
          "bgColor": "#6366F1",
          "description": "中文 AI 写作辅助、纠错润色与改写工具"
        },
        {
          "id": "sys-guide",
          "type": "system",
          "name": "使用指南",
          "size": "1x1",
          "action": "guide",
          "bgColor": "#0EA5E9",
          "iconText": "指南",
          "description": "快速了解 WebDesk 快捷键与全部功能"
        },
        {
          "id": "sys-bookmarks",
          "type": "system",
          "name": "书签管理",
          "size": "1x1",
          "action": "bookmarks",
          "bgColor": "#F59E0B",
          "iconText": "书签",
          "description": "导入/导出浏览器书签并一键整理到桌面"
        },
        {
          "id": "tool-json",
          "type": "tool",
          "name": "JSON工具",
          "size": "1x1",
          "action": "json-tool",
          "bgColor": "#10B981",
          "iconText": "JSON",
          "description": "JSON 格式化、校验、压缩与树形查看"
        },
        {
          "id": "tool-qrcode",
          "type": "tool",
          "name": "二维码",
          "size": "1x1",
          "action": "qrcode-tool",
          "bgColor": "#6366F1",
          "iconText": "QR",
          "description": "输入网址或文本即时生成可下载高清二维码"
        },
        {
          "id": "sys-wallpaper",
          "type": "system",
          "name": "壁纸",
          "size": "1x1",
          "action": "wallpaper",
          "bgColor": "#EC4899",
          "iconText": "壁纸",
          "description": "切换必应每日 4K、精选风景、纯色渐变与自定义上传壁纸"
        },
        {
          "id": "sys-settings",
          "type": "system",
          "name": "设置",
          "size": "1x1",
          "action": "settings",
          "bgColor": "#64748B",
          "iconText": "设置",
          "description": "自定义桌面图标、Dock、时钟、搜索栏与云同步备份"
        },
        {
          "id": "sys-add-icon",
          "type": "system",
          "name": "添加图标",
          "size": "1x1",
          "action": "add-icon",
          "bgColor": "#3B82F6",
          "iconText": "+",
          "description": "从 150+ 网址库挑选、添加小组件或自定义专属图标"
        }
      ]
    },
    {
      "id": "page-2",
      "name": "效率工作台",
      "items": [
        {
          "id": "widget-pomodoro",
          "type": "widget",
          "name": "番茄钟",
          "size": "2x1",
          "widgetType": "pomodoro",
          "bgColor": "#EF4444",
          "iconText": "番茄",
          "description": "25 分钟专注计时与休息节奏提醒"
        },
        {
          "id": "widget-notes",
          "type": "widget",
          "name": "便签",
          "size": "2x2",
          "widgetType": "notes",
          "bgColor": "#F59E0B",
          "iconText": "便签",
          "description": "随时记录灵感、草稿与临时备忘，自动云端同步"
        },
        {
          "id": "widget-translate",
          "type": "widget",
          "name": "快捷翻译",
          "size": "2x2",
          "widgetType": "translate",
          "bgColor": "#0EA5E9",
          "iconText": "翻译",
          "description": "桌面直接中英互译并一键直达各大翻译引擎"
        },
        {
          "id": "p2-github",
          "type": "link",
          "name": "GitHub",
          "size": "1x1",
          "url": "https://github.com/",
          "icon": "https://github.com/favicon.ico",
          "iconText": "GH",
          "bgColor": "#24292F",
          "description": "全球最大的开源代码托管与协作开发平台"
        },
        {
          "id": "p2-figma",
          "type": "link",
          "name": "Figma",
          "size": "1x1",
          "url": "https://www.figma.com/",
          "icon": "https://www.figma.com/favicon.ico",
          "iconText": "Fg",
          "bgColor": "#1E1E1E",
          "description": "云端实时协作的界面与原型设计工具"
        },
        {
          "id": "p2-yuque",
          "type": "link",
          "name": "语雀",
          "size": "1x1",
          "url": "https://www.yuque.com/",
          "icon": "https://www.yuque.com/favicon.ico",
          "iconText": "语雀",
          "bgColor": "#00B96B",
          "description": "蚂蚁集团出品的优雅云端知识库与文档工具"
        },
        {
          "id": "p2-notion",
          "type": "link",
          "name": "Notion",
          "size": "1x1",
          "url": "https://www.notion.so/",
          "icon": "https://www.notion.so/favicon.ico",
          "iconText": "N",
          "bgColor": "#191919",
          "description": "模块化笔记、数据库与个人知识管理空间"
        },
        {
          "id": "p2-feishu",
          "type": "link",
          "name": "飞书文档",
          "size": "1x1",
          "url": "https://www.feishu.cn/product/docs",
          "icon": "https://www.feishu.cn/favicon.ico",
          "iconText": "飞书",
          "bgColor": "#3370FF",
          "description": "云文档、多维表格与知识库一体化协同"
        },
        {
          "id": "p2-mdn",
          "type": "link",
          "name": "MDN Web Docs",
          "size": "1x1",
          "url": "https://developer.mozilla.org/zh-CN/",
          "icon": "https://developer.mozilla.org/favicon.ico",
          "iconText": "MDN",
          "bgColor": "#1B1B1B",
          "description": "权威的 Web 前端标准与 API 查阅文档"
        },
        {
          "id": "p2-add-icon",
          "type": "system",
          "name": "添加图标",
          "size": "1x1",
          "action": "add-icon",
          "bgColor": "#3B82F6",
          "iconText": "+",
          "description": "添加更多常用网站或小组件到此分页"
        }
      ]
    }
  ],
  "defaultDock": [
    {
      "id": "dock-bilibili",
      "type": "link",
      "name": "哔哩哔哩",
      "url": "https://www.bilibili.com/",
      "icon": "https://www.bilibili.com/favicon.ico",
      "iconText": "B站",
      "bgColor": "#FB7299"
    },
    {
      "id": "dock-weibo",
      "type": "link",
      "name": "新浪微博",
      "url": "https://weibo.com/",
      "icon": "https://weibo.com/favicon.ico",
      "iconText": "微博",
      "bgColor": "#E6162D"
    },
    {
      "id": "dock-jiemian",
      "type": "link",
      "name": "界面新闻",
      "url": "https://www.jiemian.com/",
      "icon": "https://www.jiemian.com/favicon.ico",
      "iconText": "界面",
      "bgColor": "#E60012"
    },
    {
      "id": "dock-36kr",
      "type": "link",
      "name": "36氪",
      "url": "https://36kr.com/",
      "icon": "https://36kr.com/favicon.ico",
      "iconText": "36氪",
      "bgColor": "#1D6FE2"
    },
    {
      "id": "dock-youdao-note",
      "type": "link",
      "name": "有道云笔记",
      "url": "https://note.youdao.com/",
      "icon": "https://note.youdao.com/favicon.ico",
      "iconText": "云笔",
      "bgColor": "#2B73F5"
    },
    {
      "id": "dock-fanyi-baidu",
      "type": "link",
      "name": "百度翻译",
      "url": "https://fanyi.baidu.com/",
      "icon": "https://fanyi.baidu.com/favicon.ico",
      "iconText": "翻译",
      "bgColor": "#2932E1"
    },
    {
      "id": "dock-ai-assistant",
      "type": "tool",
      "name": "AI助手",
      "icon": "",
      "iconText": "AI",
      "bgColor": "#4F46E5",
      "action": "ai-chat"
    },
    {
      "id": "dock-settings",
      "type": "system",
      "name": "设置",
      "icon": "",
      "iconText": "设置",
      "bgColor": "#64748B",
      "action": "settings"
    }
  ],
  "defaultSettings": {
    "openMode": {
      "iconOpenInNewTab": true,
      "searchOpenInNewTab": true
    },
    "searchBar": {
      "visible": true,
      "height": 46,
      "borderRadius": 24,
      "opacity": 0.8,
      "showHistory": true,
      "showSuggestions": true,
      "enableTranslate": true,
      "autoClearInput": false,
      "placeholder": "请输入搜索内容"
    },
    "dock": {
      "visible": true,
      "autoHide": false,
      "iconSize": 50,
      "opacity": 0.4,
      "showDivider": true,
      "showLabels": false
    },
    "icon": {
      "size": 64,
      "borderRadius": 16,
      "opacity": 1,
      "gapX": 32,
      "gapY": 38,
      "showName": true,
      "nameFontSize": 12,
      "nameColor": "#ffffff",
      "maxWidth": 1350
    },
    "clock": {
      "visible": true,
      "format24h": true,
      "showSeconds": false,
      "showDate": true,
      "showWeekday": true,
      "showLunar": true,
      "fontSize": 62,
      "fontWeight": 500,
      "color": "#ffffff"
    },
    "wallpaper": {
      "type": "image",
      "value": "https://cn.bing.com/th?id=OHR.ViesteItaly_ZH-CN6693499674_1920x1080.jpg",
      "thumbnail": "https://cn.bing.com/th?id=OHR.ViesteItaly_ZH-CN6693499674_400x240.jpg",
      "blur": 4,
      "maskOpacity": 0.16,
      "autoRotateBing": false
    },
    "layout": {
      "mode": "widget",
      "theme": "light",
      "scrollSwitchPage": true,
      "showPageIndicator": true
    }
  },
  "defaultWidgetData": {
    "todos": [
      {
        "id": "todo-welcome-1",
        "text": "右键桌面图标可切换 1x1 / 2x1 / 2x2 / 4x2 尺寸",
        "done": false,
        "priority": "medium",
        "createdAt": "2026-12-07T09:00:00Z"
      },
      {
        "id": "todo-welcome-2",
        "text": "双击顶部时钟体验极简模式，或点击「壁纸」切换 4K 风景",
        "done": false,
        "priority": "low",
        "createdAt": "2026-12-07T09:01:00Z"
      },
      {
        "id": "todo-welcome-3",
        "text": "登录账号即可开启多端云同步与历史备份恢复",
        "done": true,
        "priority": "high",
        "createdAt": "2026-12-07T09:02:00Z"
      }
    ],
    "notes": [
      {
        "id": "note-welcome-1",
        "title": "欢迎使用 WebDesk 云桌面",
        "content": "支持拖拽排序、图标合文件夹、多页滑动切换、必应每日壁纸与内置 AI 快捷对话助手。所有数据可一键同步至云端。",
        "updatedAt": "2026-12-07T09:00:00Z"
      }
    ],
    "weatherCity": "北京",
    "weatherCoords": {
      "lat": 39.9042,
      "lon": 116.4074
    },
    "pomodoro": {
      "focusMinutes": 25,
      "shortBreakMinutes": 5,
      "longBreakMinutes": 15,
      "completedCount": 0
    }
  }
};
