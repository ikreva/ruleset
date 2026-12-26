#!/bin/sh
# 在 OpenWrt / ImmortalWrt 路由器上运行，把 Clashoo 默认设置调整到与 2s-ui-clash.yaml（桌面/Clashoo 通用模板）匹配。
#
# 用法：
#   sh apply-clashoo-settings.sh                    # 应用推荐设置；dash_pass 为空时自动生成，已有则保留
#   sh apply-clashoo-settings.sh '你的面板secret'     # 同时指定面板 secret
#   sh apply-clashoo-settings.sh --no-bypass-china   # 同时关闭 Bypass China IPv4/IPv6（所有流量进内核）
#
# 说明：
# - 先确认 Clashoo 已更新到 S-UI 生成的最新订阅，再执行本脚本。
# - dns_leak_protect、sniffer_streaming 等关闭后，模板里的 DNS / Sniffer / QUIC 规则才会按预期生效。
# - Clashoo 在 fake-ip 模式下仍会删除模板的 fallback 和 fallback-filter.geoip，这是源码固定行为。

set -eu

CONFIG_NAME="clashoo"
NO_BYPASS_CHINA=0
SECRET_ARG=""

usage() {
	cat <<'EOF'
用法：
  sh apply-clashoo-settings.sh [--no-bypass-china] [secret]

可选参数：
  --no-bypass-china   关闭 Bypass China IPv4/IPv6（默认保持 Clashoo 当前值）
  secret              设置 Clashoo 面板 Access Secret / dash_pass
  -h, --help          显示帮助
EOF
}

for arg in "$@"; do
	case "$arg" in
		-h|--help)
			usage
			exit 0
			;;
		--no-bypass-china)
			NO_BYPASS_CHINA=1
			;;
		-*)
			echo "错误：未知参数 $arg" >&2
			usage >&2
			exit 1
			;;
		*)
			SECRET_ARG="$arg"
			;;
	esac
done

if ! command -v uci >/dev/null 2>&1; then
	echo "错误：未找到 uci，请在 OpenWrt / ImmortalWrt 路由器上执行" >&2
	exit 1
fi

if [ ! -f /etc/config/clashoo ]; then
	echo "错误：未找到 /etc/config/clashoo，请先安装并初始化 Clashoo" >&2
	exit 1
fi

gen_secret() {
	if command -v openssl >/dev/null 2>&1; then
		openssl rand -hex 16
	else
		head -c 32 /dev/urandom | sha256sum | cut -c1-32
	fi
}

uci_set() {
	uci set "${CONFIG_NAME}.config.${1}=${2}"
}

# 1. 关闭会覆盖模板 DNS / Sniffer / QUIC 行为的 Clashoo 选项
uci_set dns_leak_protect '0'
uci_set sniffer_streaming '0'
uci_set dns_respect_rules '0'
uci_set block_quic '0'

# 2. 对齐路由器模板的 IPv6 策略（模板为 dns.ipv6: false；Clashoo 通过 enable_ipv6 覆盖顶层 ipv6）
uci_set enable_ipv6 '0'
uci_set ipv6_proxy '0'

# 3. 对齐路由器模板的 TUN 配置
uci_set tcp_mode 'tun'
uci_set udp_mode 'tun'
uci_set tun_mode '1'
uci_set stack 'mips'

# 4. 确保不是仅内核模式
uci_set core_only '0'

# 5. 面板 secret：Clashoo 会用 dash_pass 覆盖模板里的 secret
CURRENT_SECRET="$(uci -q get "${CONFIG_NAME}.config.dash_pass" 2>/dev/null || true)"
if [ -n "$SECRET_ARG" ]; then
	uci_set dash_pass "$SECRET_ARG"
	echo "面板 secret：使用命令行指定的值"
elif [ -z "$CURRENT_SECRET" ]; then
	uci_set dash_pass "$(gen_secret)"
	echo "面板 secret：已生成随机值，可用 uci -q get clashoo.config.dash_pass 查看"
else
	echo "面板 secret：保留现有值"
fi

# 6. 可选的国内绕过开关
if [ "$NO_BYPASS_CHINA" = "1" ]; then
	uci_set bypass_china '0'
	uci_set bypass_china_ipv6 '0'
	echo "Bypass China IPv4/IPv6：已关闭（所有流量进内核）"
else
	echo "Bypass China IPv4/IPv6：保持当前值"
fi

uci commit "$CONFIG_NAME"
echo "Clashoo 配置已保存，正在重启服务..."
if [ -x /etc/init.d/clashoo ]; then
	/etc/init.d/clashoo restart
else
	echo "警告：未找到 /etc/init.d/clashoo，请手动重启 Clashoo" >&2
fi

echo "完成。可用以下命令检查关键项（不包含 secret）："
echo "  uci show clashoo | grep -E 'dns_leak_protect|sniffer_streaming|dns_respect_rules|block_quic|enable_ipv6|ipv6_proxy|tcp_mode|udp_mode|tun_mode|stack|core_only'"
