# Builds the awdl-controller root daemon and packages it for release.
#
# make          -> build/awdl-controller (universal binary)
# make package  -> build/awdl-controller-helper-v<N>.tar.gz and its SHA-256
# make pin      -> print the constants to paste into src/lib/helper-release.ts

# The leading # of the C define is matched with a dot on purpose. A literal #
# here starts a make comment, which truncates the $(shell ...) call.
HELPER_VERSION := $(shell sed -n 's/^.define HELPER_VERSION \([0-9][0-9]*\).*/\1/p' awdl-controller.c)

CC := xcrun clang
CFLAGS := -O2 -Wall -Wextra -arch arm64 -arch x86_64

SWIFTC := xcrun swiftc
SWIFTFLAGS := -O
AGENT_DIR := ../agent
AGENT_PLIST := com.oncloud.awdl-app-watcher.plist

BUILD_DIR := build
PACKAGE_NAME := awdl-controller-helper-v$(HELPER_VERSION)
PACKAGE_DIR := $(BUILD_DIR)/$(PACKAGE_NAME)
PACKAGE_FILE := $(BUILD_DIR)/$(PACKAGE_NAME).tar.gz

# A fixed timestamp keeps the release archive repeatable.
PACKAGE_TIMESTAMP := 202001010000.00

PLIST := com.oncloud.awdl-controller.plist
PAYLOAD := awdl-controller $(PLIST) install.sh uninstall.sh \
           awdl-app-watcher $(AGENT_PLIST) install-agent.sh uninstall-agent.sh

.PHONY: all package pin clean

all: $(BUILD_DIR)/awdl-controller $(BUILD_DIR)/awdl-app-watcher

$(BUILD_DIR)/awdl-controller: awdl-controller.c | $(BUILD_DIR)
	$(CC) $(CFLAGS) -o $@ $<

# swiftc cannot emit both slices at once, so build each and join them.
$(BUILD_DIR)/awdl-app-watcher: $(AGENT_DIR)/awdl-app-watcher.swift | $(BUILD_DIR)
	$(SWIFTC) $(SWIFTFLAGS) -target arm64-apple-macos13 -o $@.arm64 $<
	$(SWIFTC) $(SWIFTFLAGS) -target x86_64-apple-macos13 -o $@.x86_64 $<
	xcrun lipo -create -output $@ $@.arm64 $@.x86_64
	rm -f $@.arm64 $@.x86_64

$(BUILD_DIR):
	mkdir -p $(BUILD_DIR)

$(PACKAGE_FILE): $(BUILD_DIR)/awdl-controller $(BUILD_DIR)/awdl-app-watcher $(PLIST) install.sh uninstall.sh
	rm -rf $(PACKAGE_DIR)
	mkdir -p $(PACKAGE_DIR)
	install -m 755 $(BUILD_DIR)/awdl-controller $(PACKAGE_DIR)/awdl-controller
	install -m 644 $(PLIST) $(PACKAGE_DIR)/$(PLIST)
	install -m 755 install.sh $(PACKAGE_DIR)/install.sh
	install -m 755 uninstall.sh $(PACKAGE_DIR)/uninstall.sh
	install -m 755 $(BUILD_DIR)/awdl-app-watcher $(PACKAGE_DIR)/awdl-app-watcher
	install -m 644 $(AGENT_DIR)/$(AGENT_PLIST) $(PACKAGE_DIR)/$(AGENT_PLIST)
	install -m 755 $(AGENT_DIR)/install-agent.sh $(PACKAGE_DIR)/install-agent.sh
	install -m 755 $(AGENT_DIR)/uninstall-agent.sh $(PACKAGE_DIR)/uninstall-agent.sh
# The compiler output is already byte for byte repeatable, so pinning the
# timestamps and the owner makes the whole archive repeatable. The checksum in
# helper-release.ts then stays valid across rebuilds.
	touch -t $(PACKAGE_TIMESTAMP) $(addprefix $(PACKAGE_DIR)/,$(PAYLOAD))
# gzip -n keeps its own timestamp out of the header, which tar -z would set.
	COPYFILE_DISABLE=1 COPYFILE_NOACL=1 tar --uid 0 --gid 0 --numeric-owner \
		--no-mac-metadata --format ustar -cf - -C $(PACKAGE_DIR) $(PAYLOAD) \
		| gzip -n -9 >$@
	rm -rf $(PACKAGE_DIR)

package: $(PACKAGE_FILE)
	@echo ""
	@echo "package: $(PACKAGE_FILE)"
	@echo "sha256:  $$(shasum -a 256 $(PACKAGE_FILE) | cut -d' ' -f1)"

# The extension reads a local tarball through the same checksum and unpack code
# it uses for a release download, so development needs no separate install path.
pin: $(PACKAGE_FILE)
	@echo ""
	@echo "Paste into raycast/src/lib/helper-release.ts:"
	@echo ""
	@echo 'export const HELPER_VERSION = $(HELPER_VERSION);'
	@echo 'export const HELPER_SOURCE = "$(abspath $(PACKAGE_FILE))";'
	@echo 'export const HELPER_SHA256 = "'$$(shasum -a 256 $(PACKAGE_FILE) | cut -d' ' -f1)'";'

clean:
	rm -rf $(BUILD_DIR)
